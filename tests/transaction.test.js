jest.mock("../src/services/email.service", () => ({
    sendRegistrationEmail: jest.fn().mockResolvedValue(undefined),
    sendTransactionEmail: jest.fn().mockResolvedValue(undefined),
    sendTransactionFailureEmail: jest.fn().mockResolvedValue(undefined)
}))

const request = require("supertest")
const app = require("../src/app")
const db = require("./db")
const userModel = require("../src/models/user.model")
const accountModel = require("../src/models/account.model")
const ledgerModel = require("../src/models/ledger.model")

let keyCounter = 0
function nextKey() {
    return `test-key-${++keyCounter}`
}

async function registerUser(name) {
    const res = await request(app)
        .post("/api/auth/register")
        .send({ name, email: `${name.toLowerCase()}@example.com`, password: "secret123" })
    return res.body.token
}

async function createAccount(token) {
    const res = await request(app)
        .post("/api/accounts/")
        .set("Authorization", `Bearer ${token}`)
    return res.body.account._id
}

async function getBalance(token, accountId) {
    const res = await request(app)
        .get(`/api/accounts/balance/${accountId}`)
        .set("Authorization", `Bearer ${token}`)
    return res.body.balance
}

function transfer(token, body) {
    return request(app)
        .post("/api/transactions/")
        .set("Authorization", `Bearer ${token}`)
        .send(body)
}

function fund(token, toAccount, amount) {
    return request(app)
        .post("/api/transactions/system/initial-funds")
        .set("Authorization", `Bearer ${token}`)
        .send({ toAccount, amount, idempotencyKey: nextKey() })
}

let systemToken
let aliceToken
let bobToken
let aliceAccount
let bobAccount

beforeAll(async () => {
    await db.connect()

    // System user must be created directly — there is no API to grant the role
    await userModel.create({
        name: "System",
        email: "system@example.com",
        password: "secret123",
        systemUser: true
    })
    const login = await request(app)
        .post("/api/auth/login")
        .send({ email: "system@example.com", password: "secret123" })
    systemToken = login.body.token
    await createAccount(systemToken)

    aliceToken = await registerUser("Alice")
    bobToken = await registerUser("Bob")
    aliceAccount = await createAccount(aliceToken)
    bobAccount = await createAccount(bobToken)
})

afterAll(async () => {
    await db.disconnect()
})

describe("Initial funds (system user)", () => {
    test("system user can inject initial funds", async () => {
        const res = await fund(systemToken, aliceAccount, 10000)

        expect(res.status).toBe(201)
        expect(await getBalance(aliceToken, aliceAccount)).toBe(10000)
    })

    test("regular user cannot inject initial funds", async () => {
        const res = await request(app)
            .post("/api/transactions/system/initial-funds")
            .set("Authorization", `Bearer ${aliceToken}`)
            .send({ toAccount: aliceAccount, amount: 10000, idempotencyKey: nextKey() })

        expect(res.status).toBe(403)
    })

    test("rejects non-integer amounts", async () => {
        const res = await fund(systemToken, aliceAccount, 99.99)

        expect(res.status).toBe(400)
    })
})

describe("Transfers", () => {
    test("transfers money between accounts with double-entry bookkeeping", async () => {
        const res = await transfer(aliceToken, {
            fromAccount: aliceAccount,
            toAccount: bobAccount,
            amount: 2000,
            idempotencyKey: nextKey()
        })

        expect(res.status).toBe(201)
        expect(res.body.transaction.status).toBe("COMPLETED")
        expect(await getBalance(aliceToken, aliceAccount)).toBe(8000)
        expect(await getBalance(bobToken, bobAccount)).toBe(2000)

        const entries = await ledgerModel.find({ transaction: res.body.transaction._id })
        expect(entries).toHaveLength(2)
        expect(entries.map((e) => e.type).sort()).toEqual([ "CREDIT", "DEBIT" ])
    })

    test("same idempotency key does not transfer twice", async () => {
        const idempotencyKey = nextKey()
        const body = { fromAccount: aliceAccount, toAccount: bobAccount, amount: 1000, idempotencyKey }

        const first = await transfer(aliceToken, body)
        expect(first.status).toBe(201)
        const balanceAfterFirst = await getBalance(aliceToken, aliceAccount)

        const second = await transfer(aliceToken, body)
        expect(second.status).toBe(200)
        expect(second.body.message).toBe("Transaction already processed")
        expect(await getBalance(aliceToken, aliceAccount)).toBe(balanceAfterFirst)
    })

    test("rejects transfer exceeding the balance", async () => {
        const res = await transfer(aliceToken, {
            fromAccount: aliceAccount,
            toAccount: bobAccount,
            amount: 1000000,
            idempotencyKey: nextKey()
        })

        expect(res.status).toBe(400)
        expect(res.body.message).toMatch(/Insufficient balance/)
    })

    test("rejects non-integer and non-positive amounts", async () => {
        for (const amount of [ 10.5, -100, 0 ]) {
            const res = await transfer(aliceToken, {
                fromAccount: aliceAccount,
                toAccount: bobAccount,
                amount,
                idempotencyKey: nextKey()
            })
            expect(res.status).toBe(400)
        }
    })

    test("rejects transfer to the same account", async () => {
        const res = await transfer(aliceToken, {
            fromAccount: aliceAccount,
            toAccount: aliceAccount,
            amount: 100,
            idempotencyKey: nextKey()
        })

        expect(res.status).toBe(400)
    })

    test("rejects transfer from an account the user does not own", async () => {
        const res = await transfer(bobToken, {
            fromAccount: aliceAccount,
            toAccount: bobAccount,
            amount: 100,
            idempotencyKey: nextKey()
        })

        expect(res.status).toBe(403)
    })

    test("rejects transfer between accounts with different currencies", async () => {
        const bob = await userModel.findOne({ email: "bob@example.com" })
        const usdAccount = await accountModel.create({ user: bob._id, currency: "USD" })

        const res = await transfer(aliceToken, {
            fromAccount: aliceAccount,
            toAccount: usdAccount._id.toString(),
            amount: 100,
            idempotencyKey: nextKey()
        })

        expect(res.status).toBe(400)
        expect(res.body.message).toMatch(/Currency mismatch/)
    })

    test("concurrent transfers cannot overdraw the account", async () => {
        const carolToken = await registerUser("Carol")
        const carolAccount = await createAccount(carolToken)
        await fund(systemToken, carolAccount, 5000)

        // Two concurrent 4000 transfers from a 5000 balance — only one may succeed
        const results = await Promise.all([
            transfer(carolToken, { fromAccount: carolAccount, toAccount: bobAccount, amount: 4000, idempotencyKey: nextKey() }),
            transfer(carolToken, { fromAccount: carolAccount, toAccount: bobAccount, amount: 4000, idempotencyKey: nextKey() })
        ])

        const succeeded = results.filter((r) => r.status === 201)
        expect(succeeded).toHaveLength(1)

        const balance = await getBalance(carolToken, carolAccount)
        expect(balance).toBe(1000)
    })

    test("concurrent requests with the same idempotency key execute once", async () => {
        const daveToken = await registerUser("Dave")
        const daveAccount = await createAccount(daveToken)
        await fund(systemToken, daveAccount, 5000)

        const idempotencyKey = nextKey()
        const body = { fromAccount: daveAccount, toAccount: bobAccount, amount: 1000, idempotencyKey }

        const results = await Promise.all([
            transfer(daveToken, body),
            transfer(daveToken, body),
            transfer(daveToken, body)
        ])

        for (const res of results) {
            expect([ 200, 201 ]).toContain(res.status)
        }
        expect(await getBalance(daveToken, daveAccount)).toBe(4000)
    })
})

describe("Ledger immutability", () => {
    test("ledger entries cannot be updated or deleted", async () => {
        const entry = await ledgerModel.findOne({})
        expect(entry).not.toBeNull()

        await expect(
            ledgerModel.updateOne({ _id: entry._id }, { amount: 1 })
        ).rejects.toThrow(/immutable/)

        await expect(
            ledgerModel.deleteOne({ _id: entry._id })
        ).rejects.toThrow(/immutable/)
    })

    test("total debits equal total credits across the whole ledger", async () => {
        const [ totals ] = await ledgerModel.aggregate([
            {
                $group: {
                    _id: "$type",
                    total: { $sum: "$amount" }
                }
            },
            {
                $group: {
                    _id: null,
                    totals: { $push: "$total" }
                }
            }
        ])

        expect(totals.totals[ 0 ]).toBe(totals.totals[ 1 ])
    })
})
