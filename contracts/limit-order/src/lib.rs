#![no_std]
//! Limit orders that earn: an order's USDC waits in a Blend pool until
//! someone delivers the XLM its owner asked for.

use blend_contract_sdk::pool::{Client as PoolClient, Request};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address, Env,
};

// Blend request types.
const SUPPLY: u32 = 0;
const WITHDRAW: u32 = 1;
/// The smallest order: one USDC, in stroops.
const MIN_USDC: i128 = 1_0000000;
/// How far short of the deposit a fill may fall from rounding, in stroops.
const ROUNDING: i128 = 10;
/// Blend's exchange rates (`b_rate`) carry 12 decimals.
const RATE_SCALE: i128 = 1_000_000_000_000;

/// Ledgers in a day, at one ledger every five seconds.
const DAY: u32 = 17_280;
/// A waiting order's storage is kept alive this long past its last write.
const KEEP_ALIVE: u32 = 120 * DAY;
/// Storage is only extended once it has less than this left.
const EXTEND_BELOW: u32 = KEEP_ALIVE - DAY;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Open = 0,
    Filled = 1,
    Cancelled = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub owner: Address,
    /// USDC the owner put in, in stroops.
    pub usdc_amount: i128,
    /// XLM the owner wants for it, in stroops.
    pub xlm_amount: i128,
    /// This order's share of the contract's supply position in the pool.
    pub shares: i128,
    pub status: Status,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// Use at least 1 USDC and ask for more than 0 XLM.
    BadAmount = 1,
    /// There is no order with that number.
    NotFound = 2,
    /// The order was already filled or cancelled.
    NotOpen = 3,
    /// Blend returned less than the deposit, so the order cannot be filled. It can still be cancelled.
    Shortfall = 4,
    /// Blend issued zero supply shares for this deposit.
    ZeroShares = 5,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Pool,
    Usdc,
    Xlm,
    Count,
    Order(u32),
    Claimable(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Placed {
    #[topic]
    pub id: u32,
    #[topic]
    pub owner: Address,
    pub usdc_amount: i128,
    pub xlm_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Cancelled {
    #[topic]
    pub id: u32,
    #[topic]
    pub owner: Address,
    pub usdc_returned: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Filled {
    #[topic]
    pub id: u32,
    #[topic]
    pub filler: Address,
    pub xlm_amount: i128,
    pub usdc_to_filler: i128,
    pub interest_to_owner: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InterestClaimed {
    #[topic]
    pub owner: Address,
    pub amount: i128,
}

#[contract]
pub struct LimitOrder;

#[contractimpl]
impl LimitOrder {
    pub fn __constructor(env: Env, pool: Address, usdc: Address, xlm: Address) {
        assert!(usdc != xlm, "usdc and xlm must differ");
        assert!(pool != usdc && pool != xlm, "pool must differ from tokens");
        let storage = env.storage().instance();
        storage.set(&DataKey::Pool, &pool);
        storage.set(&DataKey::Usdc, &usdc);
        storage.set(&DataKey::Xlm, &xlm);
        extend_instance(&env);
    }

    /// Lends `usdc_amount` of the owner's USDC to the pool and records an
    /// order to buy `xlm_amount` XLM with it. Returns the order's id.
    pub fn place(
        env: Env,
        owner: Address,
        usdc_amount: i128,
        xlm_amount: i128,
    ) -> Result<u32, Error> {
        owner.require_auth();
        if usdc_amount < MIN_USDC || xlm_amount <= 0 {
            return Err(Error::BadAmount);
        }
        let pool = PoolClient::new(&env, &stored_address(&env, &DataKey::Pool));
        let usdc = stored_address(&env, &DataKey::Usdc);
        let token = token::Client::new(&env, &usdc);
        let me = env.current_contract_address();

        token.transfer(&owner, &me, &usdc_amount);

        // The pool pulls the USDC with this allowance. The order's share is
        // whatever its deposit added to the contract's supply position.
        let reserve = pool.get_reserve(&usdc).config.index;
        let before = pool.get_positions(&me).supply.get(reserve).unwrap_or(0);
        token.approve(&me, &pool.address, &usdc_amount, &env.ledger().sequence());
        let deposit = Request {
            request_type: SUPPLY,
            address: usdc,
            amount: usdc_amount,
        };
        let positions = pool.submit_with_allowance(&me, &me, &me, &vec![&env, deposit]);
        let shares = positions.supply.get(reserve).unwrap_or(0) - before;
        if shares <= 0 {
            return Err(Error::ZeroShares);
        }

        let id = Self::count(env.clone())
            .checked_add(1)
            .expect("order id overflow");
        env.storage().instance().set(&DataKey::Count, &id);
        extend_instance(&env);
        let order = Order {
            owner: owner.clone(),
            usdc_amount,
            xlm_amount,
            shares,
            status: Status::Open,
        };
        write_order(&env, id, &order);
        Placed {
            id,
            owner,
            usdc_amount,
            xlm_amount,
        }
        .publish(&env);
        Ok(id)
    }

    /// Anyone may fill an open order: `filler` pays the owner the XLM asked
    /// for and receives the order's USDC. Interest goes to the owner (or is
    /// held as claimable if the owner's USDC trustline cannot receive it).
    pub fn fill(env: Env, id: u32, filler: Address) -> Result<(), Error> {
        filler.require_auth();
        extend_instance(&env);
        let mut order = read_open_order(&env, id)?;
        order.status = Status::Filled;
        write_order(&env, id, &order);

        let received = withdraw(&env, order.shares);
        if !covers_deposit(received, order.usdc_amount) {
            // Returning an error undoes the withdrawal and the status change.
            return Err(Error::Shortfall);
        }
        let xlm = token::Client::new(&env, &stored_address(&env, &DataKey::Xlm));
        xlm.transfer(&filler, &order.owner, &order.xlm_amount);

        let usdc = token::Client::new(&env, &stored_address(&env, &DataKey::Usdc));
        let me = env.current_contract_address();
        let usdc_to_filler = received.min(order.usdc_amount);
        let interest_to_owner = received - usdc_to_filler;
        usdc.transfer(&me, &filler, &usdc_to_filler);
        if interest_to_owner > 0 {
            let pushed = matches!(
                usdc.try_transfer(&me, &order.owner, &interest_to_owner),
                Ok(Ok(()))
            );
            if !pushed {
                credit_claimable(&env, &order.owner, interest_to_owner);
            }
        }
        Filled {
            id,
            filler,
            xlm_amount: order.xlm_amount,
            usdc_to_filler,
            interest_to_owner,
        }
        .publish(&env);
        Ok(())
    }

    /// Returns the order's USDC, with what it earned, to its owner.
    pub fn cancel(env: Env, id: u32) -> Result<(), Error> {
        extend_instance(&env);
        let mut order = read_open_order(&env, id)?;
        order.owner.require_auth();
        order.status = Status::Cancelled;
        write_order(&env, id, &order);

        let returned = withdraw(&env, order.shares);
        if returned > 0 {
            let usdc = token::Client::new(&env, &stored_address(&env, &DataKey::Usdc));
            usdc.transfer(&env.current_contract_address(), &order.owner, &returned);
        }
        Cancelled {
            id,
            owner: order.owner,
            usdc_returned: returned,
        }
        .publish(&env);
        Ok(())
    }

    /// Unclaimed USDC interest held for `owner` after a fill could not push it directly.
    pub fn claimable_interest(env: Env, owner: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Claimable(owner))
            .unwrap_or(0)
    }

    /// Transfers any unclaimed USDC interest held for `owner`.
    pub fn claim_interest(env: Env, owner: Address) -> i128 {
        owner.require_auth();
        extend_instance(&env);
        let key = DataKey::Claimable(owner.clone());
        let storage = env.storage().persistent();
        let amount: i128 = storage.get(&key).unwrap_or(0);
        if amount <= 0 {
            return 0;
        }
        storage.remove(&key);
        let usdc = token::Client::new(&env, &stored_address(&env, &DataKey::Usdc));
        usdc.transfer(&env.current_contract_address(), &owner, &amount);
        InterestClaimed { owner, amount }.publish(&env);
        amount
    }

    /// The order as stored.
    pub fn order(env: Env, id: u32) -> Result<Order, Error> {
        read_order(&env, id)
    }

    /// The USDC an open order could take out of the pool now; 0 once closed.
    pub fn value(env: Env, id: u32) -> Result<i128, Error> {
        let order = read_order(&env, id)?;
        if order.status != Status::Open {
            return Ok(0);
        }
        Ok(value_of(&env, order.shares))
    }

    /// How many orders were ever placed. Ids run from 1 to this number.
    pub fn count(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }
}

/// An address the constructor stored.
fn stored_address(env: &Env, key: &DataKey) -> Address {
    env.storage().instance().get(key).unwrap()
}

fn extend_instance(env: &Env) {
    env.storage().instance().extend_ttl(EXTEND_BELOW, KEEP_ALIVE);
}

fn credit_claimable(env: &Env, owner: &Address, amount: i128) {
    let key = DataKey::Claimable(owner.clone());
    let storage = env.storage().persistent();
    let current: i128 = storage.get(&key).unwrap_or(0);
    let updated = current.checked_add(amount).expect("claimable overflow");
    storage.set(&key, &updated);
    storage.extend_ttl(&key, EXTEND_BELOW, KEEP_ALIVE);
}

fn read_order(env: &Env, id: u32) -> Result<Order, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Order(id))
        .ok_or(Error::NotFound)
}

/// The order, if it can still be filled or cancelled.
fn read_open_order(env: &Env, id: u32) -> Result<Order, Error> {
    let order = read_order(env, id)?;
    if order.status != Status::Open {
        return Err(Error::NotOpen);
    }
    Ok(order)
}

fn write_order(env: &Env, id: u32, order: &Order) {
    let key = DataKey::Order(id);
    let storage = env.storage().persistent();
    storage.set(&key, order);
    storage.extend_ttl(&key, EXTEND_BELOW, KEEP_ALIVE);
}

/// What `shares` of the supply position are worth in USDC, rounded down. The
/// pool rounds the shares it burns for a withdrawal up, so withdrawing this
/// amount never takes more than `shares`.
fn value_of(env: &Env, shares: i128) -> i128 {
    let pool = PoolClient::new(env, &stored_address(env, &DataKey::Pool));
    let reserve = pool.get_reserve(&stored_address(env, &DataKey::Usdc));
    shares * reserve.data.b_rate / RATE_SCALE
}

/// Whether a withdrawal is the whole deposit, give or take rounding in the
/// pool. Anything shorter means the pool has lost money.
fn covers_deposit(received: i128, deposit: i128) -> bool {
    received >= deposit - ROUNDING
}

/// Takes `shares` worth of USDC out of the pool and returns what arrived.
fn withdraw(env: &Env, shares: i128) -> i128 {
    let amount = value_of(env, shares);
    if amount <= 0 {
        return 0;
    }
    let usdc = stored_address(env, &DataKey::Usdc);
    let token = token::Client::new(env, &usdc);
    let me = env.current_contract_address();
    let before = token.balance(&me);
    let request = Request {
        request_type: WITHDRAW,
        address: usdc,
        amount,
    };
    PoolClient::new(env, &stored_address(env, &DataKey::Pool)).submit(
        &me,
        &me,
        &me,
        &vec![env, request],
    );
    token.balance(&me) - before
}

#[cfg(test)]
mod test;
