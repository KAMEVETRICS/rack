//! Every test runs against a real Blend v2 pool deployed inside the Soroban
//! test host. Only the price oracle is a mock, and only Blend reads it.

use blend_contract_sdk::{
    pool,
    testutils::{default_reserve_config, BlendFixture},
};
use sep_40_oracle::testutils::{Asset, MockPriceOracleClient, MockPriceOracleWASM};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, BytesN as _, Events as _, Ledger as _,
    },
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, Event as _, String, Symbol,
};

use crate::{Cancelled, DataKey, Filled, LimitOrder, LimitOrderClient, Placed, Status};

/// One USDC or one XLM in stroops.
const UNIT: i128 = 1_0000000;
const DEPOSIT: i128 = 100 * UNIT;
const ASKED: i128 = 500 * UNIT;

// Blend request types.
const SUPPLY: u32 = 0;
const SUPPLY_COLLATERAL: u32 = 2;
const BORROW: u32 = 4;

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
    let new_token = || {
        env.register_stellar_asset_contract_v2(admin.clone())
            .address()
    };
    let (blnd, usdc, xlm) = (new_token(), new_token(), new_token());
    let blend = BlendFixture::deploy(&env, &admin, &blnd, &usdc);

    let oracle_id = env.register(MockPriceOracleWASM, ());
    let oracle = MockPriceOracleClient::new(&env, &oracle_id);
    oracle.set_data(
        &admin,
        &Asset::Other(Symbol::new(&env, "USD")),
        &vec![
            &env,
            Asset::Stellar(usdc.clone()),
            Asset::Stellar(xlm.clone())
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
        &0_1000000,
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
    submit(&env, &pool, &borrower, SUPPLY_COLLATERAL, &xlm, 50_000 * UNIT);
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
