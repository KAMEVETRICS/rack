//! Every test runs against a real Blend v2 pool deployed inside the Soroban
//! test host. Only the price oracle is a mock, and only Blend reads it.

use blend_contract_sdk::{
    pool,
    testutils::{default_reserve_config, BlendFixture},
};
use sep_40_oracle::testutils::{Asset, MockPriceOracleClient, MockPriceOracleWASM};
use soroban_sdk::{
    contracttype,
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, BytesN as _, Events as _, IssuerFlags, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, Event as _, IntoVal, String, Symbol,
};

use crate::{
    covers_deposit, Cancelled, DataKey, Error, Filled, InterestClaimed, LimitOrder,
    LimitOrderClient, Placed, Status,
};

/// One USDC or one XLM in stroops.
const UNIT: i128 = 1_0000000;
const DEPOSIT: i128 = 100 * UNIT;
const ASKED: i128 = 500 * UNIT;

// Blend request types.
const SUPPLY: u32 = 0;
const SUPPLY_COLLATERAL: u32 = 2;
const BORROW: u32 = 4;
const REPAY: u32 = 5;

struct Fixture<'a> {
    env: Env,
    usdc: TokenClient<'a>,
    xlm: TokenClient<'a>,
    pool: pool::Client<'a>,
    orders: LimitOrderClient<'a>,
    owner: Address,
    filler: Address,
    borrower: Address,
}

/// A live pool with a lender and a borrower, the order contract on top of it,
/// an owner holding 200 USDC and a filler holding 1,000 XLM.
fn setup<'a>() -> Fixture<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| {
        ledger.min_persistent_entry_ttl = 1_000_000;
        ledger.min_temp_entry_ttl = 1_000_000;
        ledger.max_entry_ttl = 3_110_400;
    });

    let admin = Address::generate(&env);
    let blnd = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let usdc_sac = env.register_stellar_asset_contract_v2(admin.clone());
    usdc_sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let usdc = usdc_sac.address();
    let xlm = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let blend = BlendFixture::deploy(&env, &admin, &blnd, &usdc);

    let oracle_id = env.register(MockPriceOracleWASM, ());
    let oracle = MockPriceOracleClient::new(&env, &oracle_id);
    oracle.set_data(
        &admin,
        &Asset::Other(Symbol::new(&env, "USD")),
        &vec![
            &env,
            Asset::Stellar(usdc.clone()),
            Asset::Stellar(xlm.clone()),
        ],
        &7,
        &300,
    );
    oracle.set_price_stable(&vec![&env, UNIT, UNIT / 10]); // USDC $1, XLM $0.10

    let pool_id = blend.pool_factory.deploy(
        &admin,
        &String::from_str(&env, "test"),
        &BytesN::<32>::random(&env),
        &oracle_id,
        &1_000_000, // the backstop takes 10% of interest
        &4,
        &UNIT,
    );
    let pool = pool::Client::new(&env, &pool_id);
    for asset in [&usdc, &xlm] {
        pool.queue_set_reserve(asset, &default_reserve_config());
        pool.set_reserve(asset);
    }
    blend.backstop.deposit(&admin, &pool_id, &(50_000 * UNIT));
    pool.set_status(&3);
    pool.update_status();

    let lender = Address::generate(&env);
    let borrower = Address::generate(&env);
    StellarAssetClient::new(&env, &usdc).mint(&lender, &(1_000 * UNIT));
    StellarAssetClient::new(&env, &xlm).mint(&borrower, &(50_000 * UNIT));
    submit(&env, &pool, &lender, SUPPLY, &usdc, 1_000 * UNIT);
    submit(
        &env,
        &pool,
        &borrower,
        SUPPLY_COLLATERAL,
        &xlm,
        50_000 * UNIT,
    );
    submit(&env, &pool, &borrower, BORROW, &usdc, 800 * UNIT);

    let orders_id = env.register(LimitOrder, (pool_id, usdc.clone(), xlm.clone()));
    let owner = Address::generate(&env);
    let filler = Address::generate(&env);
    StellarAssetClient::new(&env, &usdc).mint(&owner, &(200 * UNIT));
    StellarAssetClient::new(&env, &xlm).mint(&filler, &(1_000 * UNIT));

    Fixture {
        usdc: TokenClient::new(&env, &usdc),
        xlm: TokenClient::new(&env, &xlm),
        pool,
        orders: LimitOrderClient::new(&env, &orders_id),
        owner,
        filler,
        borrower,
        env,
    }
}

fn submit(
    env: &Env,
    pool: &pool::Client,
    user: &Address,
    request_type: u32,
    asset: &Address,
    amount: i128,
) {
    let request = pool::Request {
        request_type,
        address: asset.clone(),
        amount,
    };
    pool.submit(user, user, user, &vec![env, request]);
}

/// Blend's storage key for a reserve's exchange rates, so a test can change them.
#[contracttype]
enum PoolKey {
    ResData(Address),
}

/// Does what Blend does when it writes off bad debt: every supplier's share of
/// the USDC reserve is worth 1% less.
fn lose_one_percent(f: &Fixture) {
    f.env.as_contract(&f.pool.address, || {
        let storage = f.env.storage().persistent();
        let key = PoolKey::ResData(f.usdc.address.clone());
        let mut reserve: pool::ReserveData = storage.get(&key).unwrap();
        reserve.b_rate = reserve.b_rate * 99 / 100;
        storage.set(&key, &reserve);
    });
}

/// Moves the ledger 30 days on, so the borrower owes a month of interest.
fn wait_30_days(env: &Env) {
    env.ledger().with_mut(|ledger| {
        ledger.timestamp += 30 * 86_400;
        ledger.sequence_number += 30 * 17_280;
    });
}

impl Fixture<'_> {
    fn place(&self) -> u32 {
        self.orders.place(&self.owner, &DEPOSIT, &ASKED)
    }

    /// The order contract's supply position in the USDC reserve (index 0).
    fn pool_shares(&self) -> i128 {
        let positions = self.pool.get_positions(&self.orders.address);
        positions.supply.get(0).unwrap_or(0)
    }
}

#[test]
fn place_lends_usdc_to_blend() {
    let f = setup();

    let id = f.place();

    let placed = Placed {
        id: 1,
        owner: f.owner.clone(),
        usdc_amount: DEPOSIT,
        xlm_amount: ASKED,
    };
    assert_eq!(
        f.env.events().all().filter_by_contract(&f.orders.address),
        [placed.to_xdr(&f.env, &f.orders.address)]
    );
    assert_eq!(id, 1);
    assert_eq!(f.orders.count(), 1);
    assert_eq!(f.usdc.balance(&f.owner), 100 * UNIT);
    assert_eq!(f.usdc.balance(&f.orders.address), 0);

    let order = f.orders.order(&id);
    assert_eq!(order.owner, f.owner);
    assert_eq!(order.usdc_amount, DEPOSIT);
    assert_eq!(order.xlm_amount, ASKED);
    assert_eq!(order.status, Status::Open);
    assert!(order.shares > 0);
    assert_eq!(f.pool_shares(), order.shares);
}

#[test]
fn a_waiting_order_is_kept_alive() {
    let f = setup();

    let id = f.place();

    let days_120 = 120 * 17_280; // in ledgers
    f.env.as_contract(&f.orders.address, || {
        let storage = f.env.storage();
        assert_eq!(storage.persistent().get_ttl(&DataKey::Order(id)), days_120);
        assert_eq!(storage.instance().get_ttl(), days_120);
    });
}

#[test]
fn cancel_returns_usdc_and_interest() {
    let f = setup();
    let id = f.place();
    assert!(DEPOSIT - f.orders.value(&id) <= 1); // rounded down
    wait_30_days(&f.env);
    let worth = f.orders.value(&id);
    let before = f.usdc.balance(&f.owner);

    f.orders.cancel(&id);

    let cancelled = Cancelled {
        id,
        owner: f.owner.clone(),
        usdc_returned: worth,
    };
    assert_eq!(
        f.env.events().all().filter_by_contract(&f.orders.address),
        [cancelled.to_xdr(&f.env, &f.orders.address)]
    );
    assert!(worth > DEPOSIT);
    assert_eq!(f.usdc.balance(&f.owner) - before, worth);
    assert_eq!(f.orders.order(&id).status, Status::Cancelled);
    assert_eq!(f.orders.value(&id), 0);
    assert_eq!(f.usdc.balance(&f.orders.address), 0);
    assert!(f.pool_shares() <= 1);
}

#[test]
fn fill_pays_xlm_and_interest() {
    let f = setup();
    let id = f.place();
    wait_30_days(&f.env);
    let interest = f.orders.value(&id) - DEPOSIT;
    let owner_usdc = f.usdc.balance(&f.owner);

    f.orders.fill(&id, &f.filler);

    let filled = Filled {
        id,
        filler: f.filler.clone(),
        xlm_amount: ASKED,
        usdc_to_filler: DEPOSIT,
        interest_to_owner: interest,
    };
    assert_eq!(
        f.env.events().all().filter_by_contract(&f.orders.address),
        [filled.to_xdr(&f.env, &f.orders.address)]
    );
    assert!(interest > 0);
    assert_eq!(f.xlm.balance(&f.owner), ASKED);
    assert_eq!(f.usdc.balance(&f.owner) - owner_usdc, interest);
    assert_eq!(f.usdc.balance(&f.filler), DEPOSIT);
    assert_eq!(f.xlm.balance(&f.filler), 1_000 * UNIT - ASKED);
    assert_eq!(f.orders.order(&id).status, Status::Filled);
    assert_eq!(f.usdc.balance(&f.orders.address), 0);
    assert!(f.pool_shares() <= 1);
}

#[test]
fn orders_stay_separate() {
    let f = setup();
    let first = f.place();
    wait_30_days(&f.env); // the second order buys its share at a higher rate
    let other = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.usdc.address).mint(&other, &(40 * UNIT));
    let second = f.orders.place(&other, &(40 * UNIT), &(200 * UNIT));
    wait_30_days(&f.env);
    let second_worth = f.orders.value(&second);

    f.orders.fill(&first, &f.filler);

    assert!(second_worth >= 40 * UNIT);
    assert_eq!(f.orders.value(&second), second_worth);
    // The money behind the second order is still in the pool.
    assert!(f.pool_shares() >= f.orders.order(&second).shares);
    f.orders.cancel(&second);
    assert_eq!(f.usdc.balance(&other), second_worth);
    assert_eq!(f.usdc.balance(&f.orders.address), 0);
}

#[test]
fn each_call_needs_its_signer() {
    let f = setup();
    let env = &f.env;
    let contract = &f.orders.address;
    let stranger = Address::generate(env);

    // What the owner signs to place: the call and the USDC leaving their account.
    let pay_usdc = MockAuthInvoke {
        contract: &f.usdc.address,
        fn_name: "transfer",
        args: (f.owner.clone(), contract.clone(), DEPOSIT).into_val(env),
        sub_invokes: &[],
    };
    let place = MockAuthInvoke {
        contract,
        fn_name: "place",
        args: (f.owner.clone(), DEPOSIT, ASKED).into_val(env),
        sub_invokes: &[pay_usdc],
    };
    let signed_by = |address, invoke| [MockAuth { address, invoke }];

    let result = f
        .orders
        .mock_auths(&signed_by(&stranger, &place))
        .try_place(&f.owner, &DEPOSIT, &ASKED);
    assert!(result.is_err(), "a stranger placed with the owner's USDC");
    let id = f
        .orders
        .mock_auths(&signed_by(&f.owner, &place))
        .place(&f.owner, &DEPOSIT, &ASKED);

    // Only the owner can cancel.
    let cancel = MockAuthInvoke {
        contract,
        fn_name: "cancel",
        args: (id,).into_val(env),
        sub_invokes: &[],
    };
    let result = f
        .orders
        .mock_auths(&signed_by(&stranger, &cancel))
        .try_cancel(&id);
    assert!(result.is_err(), "a stranger cancelled the order");
    assert_eq!(f.orders.order(&id).status, Status::Open);

    // Only the filler can commit the filler's XLM.
    let pay_xlm = MockAuthInvoke {
        contract: &f.xlm.address,
        fn_name: "transfer",
        args: (f.filler.clone(), f.owner.clone(), ASKED).into_val(env),
        sub_invokes: &[],
    };
    let fill = MockAuthInvoke {
        contract,
        fn_name: "fill",
        args: (id, f.filler.clone()).into_val(env),
        sub_invokes: &[pay_xlm],
    };
    let result = f
        .orders
        .mock_auths(&signed_by(&f.owner, &fill))
        .try_fill(&id, &f.filler);
    assert!(result.is_err(), "the order was filled without the filler");
    f.orders
        .mock_auths(&signed_by(&f.filler, &fill))
        .fill(&id, &f.filler);
    assert_eq!(f.orders.order(&id).status, Status::Filled);

    env.mock_all_auths();
    let second = f.place();
    let cancel = MockAuthInvoke {
        contract,
        fn_name: "cancel",
        args: (second,).into_val(env),
        sub_invokes: &[],
    };
    f.orders
        .mock_auths(&signed_by(&f.owner, &cancel))
        .cancel(&second);
    assert_eq!(f.orders.order(&second).status, Status::Cancelled);
}

#[test]
fn an_order_closes_once() {
    let f = setup();
    let filled = f.place();
    let cancelled = f.place();
    let open = {
        StellarAssetClient::new(&f.env, &f.usdc.address).mint(&f.owner, &DEPOSIT);
        f.place()
    };
    f.orders.fill(&filled, &f.filler);
    f.orders.cancel(&cancelled);

    for id in [filled, cancelled] {
        assert_eq!(f.orders.try_fill(&id, &f.filler), Err(Ok(Error::NotOpen)));
        assert_eq!(f.orders.try_cancel(&id), Err(Ok(Error::NotOpen)));
    }
    assert_eq!(f.orders.try_fill(&9, &f.filler), Err(Ok(Error::NotFound)));
    assert_eq!(f.orders.try_cancel(&9), Err(Ok(Error::NotFound)));

    // Nothing moved on the refused calls.
    assert_eq!(f.xlm.balance(&f.owner), ASKED);
    assert!(f.pool_shares() >= f.orders.order(&open).shares);
}

#[test]
fn refuses_bad_amounts() {
    let f = setup();

    let too_small = UNIT - 1; // under one USDC
    for (usdc, xlm) in [
        (too_small, ASKED),
        (0, ASKED),
        (-DEPOSIT, ASKED),
        (DEPOSIT, 0),
        (DEPOSIT, -1),
    ] {
        assert_eq!(
            f.orders.try_place(&f.owner, &usdc, &xlm),
            Err(Ok(Error::BadAmount)),
            "usdc {usdc}, xlm {xlm}"
        );
    }

    assert_eq!(f.orders.count(), 0);
    assert_eq!(f.usdc.balance(&f.owner), 200 * UNIT);
    assert_eq!(f.orders.place(&f.owner, &UNIT, &1), 1); // the smallest order
}

#[test]
fn rounding_rule() {
    assert!(covers_deposit(DEPOSIT - 10, DEPOSIT)); // 10 stroops short passes
    assert!(!covers_deposit(DEPOSIT - 11, DEPOSIT)); // 11 fails
    assert!(covers_deposit(DEPOSIT + 1, DEPOSIT));
}

#[test]
fn a_pool_loss_refuses_the_fill_but_not_the_cancel() {
    let f = setup();
    let id = f.place();
    lose_one_percent(&f);

    assert_eq!(f.orders.try_fill(&id, &f.filler), Err(Ok(Error::Shortfall)));
    assert_eq!(f.orders.order(&id).status, Status::Open);
    assert_eq!(f.xlm.balance(&f.filler), 1_000 * UNIT);
    assert_eq!(f.xlm.balance(&f.owner), 0);

    let before = f.usdc.balance(&f.owner);
    f.orders.cancel(&id);
    let returned = f.usdc.balance(&f.owner) - before;
    assert!(returned < DEPOSIT);
    assert!(returned >= 99 * UNIT - 10);
}

#[test]
fn no_free_cash_leaves_order_open() {
    let f = setup();
    let id = f.place();
    // The borrower takes all but 60 of the 1,100 USDC in the pool.
    submit(
        &f.env,
        &f.pool,
        &f.borrower,
        BORROW,
        &f.usdc.address,
        240 * UNIT,
    );
    let owner_usdc = f.usdc.balance(&f.owner);

    assert!(f.orders.try_cancel(&id).is_err());
    assert!(f.orders.try_fill(&id, &f.filler).is_err());

    assert_eq!(f.orders.order(&id).status, Status::Open);
    assert_eq!(f.usdc.balance(&f.owner), owner_usdc);
    assert_eq!(f.xlm.balance(&f.filler), 1_000 * UNIT);

    // Once some cash comes back, the same cancel goes through.
    submit(
        &f.env,
        &f.pool,
        &f.borrower,
        REPAY,
        &f.usdc.address,
        240 * UNIT,
    );
    f.orders.cancel(&id);
    assert!(f.usdc.balance(&f.owner) >= owner_usdc + DEPOSIT - 1);
}

#[test]
fn every_error_says_what_went_wrong() {
    use soroban_sdk::xdr::{Limits, ReadXdr, ScSpecEntry};
    // Wallets and scripts show these descriptions when the contract refuses a call.
    let entry = ScSpecEntry::from_xdr(Error::spec_xdr(), Limits::none()).unwrap();
    let ScSpecEntry::UdtErrorEnumV0(errors) = entry else {
        panic!("not an error list");
    };
    assert_eq!(errors.cases.len(), 5);
    for case in errors.cases.iter() {
        assert!(!case.doc.is_empty(), "{:?} has no description", case.name);
    }
}

#[test]
#[should_panic(expected = "usdc and xlm must differ")]
fn constructor_rejects_duplicate_tokens() {
    let env = Env::default();
    let pool = Address::generate(&env);
    let token = Address::generate(&env);
    env.register(LimitOrder, (pool, token.clone(), token));
}

#[test]
fn fill_and_cancel_extend_instance_ttl() {
    let f = setup();
    let first = f.place();
    let second = f.place();
    let days_120 = 120 * 17_280;

    wait_30_days(&f.env);
    f.orders.fill(&first, &f.filler);
    f.env.as_contract(&f.orders.address, || {
        assert_eq!(f.env.storage().instance().get_ttl(), days_120);
    });

    wait_30_days(&f.env);
    f.orders.cancel(&second);
    f.env.as_contract(&f.orders.address, || {
        assert_eq!(f.env.storage().instance().get_ttl(), days_120);
    });
}

#[test]
fn fill_holds_interest_when_owner_usdc_transfer_fails_and_owner_can_claim() {
    let f = setup();
    let id = f.place();
    wait_30_days(&f.env);
    let expected_interest = f.orders.value(&id) - DEPOSIT;
    assert!(expected_interest > 0);

    // Deauthorize the owner's USDC balance so direct push transfer fails during fill.
    let usdc_admin = StellarAssetClient::new(&f.env, &f.usdc.address);
    usdc_admin.set_authorized(&f.owner, &false);

    f.orders.fill(&id, &f.filler);

    assert_eq!(f.orders.order(&id).status, Status::Filled);
    assert_eq!(f.xlm.balance(&f.owner), ASKED);
    assert_eq!(f.usdc.balance(&f.filler), DEPOSIT);
    assert_eq!(f.orders.claimable_interest(&f.owner), expected_interest);
    assert_eq!(f.usdc.balance(&f.orders.address), expected_interest);

    // Re-authorize owner's USDC balance and claim held interest.
    usdc_admin.set_authorized(&f.owner, &true);
    let before = f.usdc.balance(&f.owner);
    let claimed = f.orders.claim_interest(&f.owner);
    assert_eq!(claimed, expected_interest);
    assert_eq!(f.usdc.balance(&f.owner) - before, expected_interest);
    assert_eq!(f.orders.claimable_interest(&f.owner), 0);
    assert_eq!(f.usdc.balance(&f.orders.address), 0);
    assert_eq!(
        f.env.events().all().filter_by_contract(&f.orders.address),
        [InterestClaimed {
            owner: f.owner.clone(),
            amount: expected_interest,
        }
        .to_xdr(&f.env, &f.orders.address)]
    );
}

#[test]
fn cancel_succeeds_even_on_total_pool_loss() {
    let f = setup();
    let id = f.place();
    // Drop b_rate to 1 (1e-12x) so value_of(shares) rounds down to 0 without dividing by zero in Blend.
    f.env.as_contract(&f.pool.address, || {
        let storage = f.env.storage().persistent();
        let key = PoolKey::ResData(f.usdc.address.clone());
        let mut reserve: pool::ReserveData = storage.get(&key).unwrap();
        reserve.b_rate = 1;
        storage.set(&key, &reserve);
    });

    let before = f.usdc.balance(&f.owner);
    f.orders.cancel(&id);
    assert_eq!(f.orders.order(&id).status, Status::Cancelled);
    assert_eq!(f.usdc.balance(&f.owner), before);
}

#[test]
fn place_refuses_zero_shares() {
    let f = setup();
    // Inflate b_rate to 1e8x so a 1 USDC deposit would yield 0 supply shares.
    f.env.as_contract(&f.pool.address, || {
        let storage = f.env.storage().persistent();
        let key = PoolKey::ResData(f.usdc.address.clone());
        let mut reserve: pool::ReserveData = storage.get(&key).unwrap();
        reserve.b_rate = 100_000_000_000_000_000_000;
        storage.set(&key, &reserve);
    });

    let before = f.usdc.balance(&f.owner);
    assert!(f.orders.try_place(&f.owner, &UNIT, &ASKED).is_err());
    assert_eq!(f.usdc.balance(&f.owner), before);
    assert_eq!(f.orders.count(), 0);
}
