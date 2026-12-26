#![no_std]
//! Limit orders that earn: an order's USDC waits in a Blend pool until
//! someone delivers the XLM its owner asked for.

use blend_contract_sdk::pool::{Client as PoolClient, Request};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address, Env,
};

// Blend request types.
const SUPPLY: u32 = 0;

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
    BadAmount = 1,
    NotFound = 2,
    NotOpen = 3,
    Shortfall = 4,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Pool,
    Usdc,
    Xlm,
    Count,
    Order(u32),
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

#[contract]
pub struct LimitOrder;

#[contractimpl]
impl LimitOrder {
    pub fn __constructor(env: Env, pool: Address, usdc: Address, xlm: Address) {
        let storage = env.storage().instance();
        storage.set(&DataKey::Pool, &pool);
        storage.set(&DataKey::Usdc, &usdc);
        storage.set(&DataKey::Xlm, &xlm);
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

        let id = Self::count(env.clone()) + 1;
        env.storage().instance().set(&DataKey::Count, &id);
        env.storage().instance().extend_ttl(EXTEND_BELOW, KEEP_ALIVE);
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

    pub fn fill(_env: Env, _id: u32, _filler: Address) -> Result<(), Error> {
        Ok(())
    }

    pub fn cancel(_env: Env, _id: u32) -> Result<(), Error> {
        Ok(())
    }

    pub fn order(env: Env, id: u32) -> Result<Order, Error> {
        read_order(&env, id)
    }

    pub fn value(_env: Env, _id: u32) -> Result<i128, Error> {
        Ok(0)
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

fn read_order(env: &Env, id: u32) -> Result<Order, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Order(id))
        .ok_or(Error::NotFound)
}

fn write_order(env: &Env, id: u32, order: &Order) {
    let key = DataKey::Order(id);
    let storage = env.storage().persistent();
    storage.set(&key, order);
    storage.extend_ttl(&key, EXTEND_BELOW, KEEP_ALIVE);
}

#[cfg(test)]
mod test;
