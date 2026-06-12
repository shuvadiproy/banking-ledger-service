jest.mock("../src/services/email.service", () => ({
    sendRegistrationEmail: jest.fn().mockResolvedValue(undefined),
    sendTransactionEmail: jest.fn().mockResolvedValue(undefined),
    sendTransactionFailureEmail: jest.fn().mockResolvedValue(undefined)
}))

const request = require("supertest")
const app = require("../src/app")
const db = require("./db")

beforeAll(async () => {
    await db.connect()
})

afterAll(async () => {
    await db.disconnect()
})

describe("Auth", () => {
    const user = {
        name: "Alice",
        email: "alice@example.com",
        password: "secret123"
    }

    test("registers a new user and returns a token", async () => {
        const res = await request(app)
            .post("/api/auth/register")
            .send(user)

        expect(res.status).toBe(201)
        expect(res.body.user.email).toBe(user.email)
        expect(res.body.token).toBeDefined()
        expect(res.headers["set-cookie"].join(";")).toContain("token=")
    })

    test("rejects duplicate registration", async () => {
        const res = await request(app)
            .post("/api/auth/register")
            .send(user)

        expect(res.status).toBe(422)
    })

    test("logs in with valid credentials", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: user.email, password: user.password })

        expect(res.status).toBe(200)
        expect(res.body.token).toBeDefined()
    })

    test("rejects login with wrong password", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: user.email, password: "wrong-password" })

        expect(res.status).toBe(401)
    })

    test("blacklisted token is rejected after logout", async () => {
        const login = await request(app)
            .post("/api/auth/login")
            .send({ email: user.email, password: user.password })

        const token = login.body.token

        const before = await request(app)
            .get("/api/accounts/")
            .set("Authorization", `Bearer ${token}`)
        expect(before.status).toBe(200)

        const logout = await request(app)
            .post("/api/auth/logout")
            .set("Authorization", `Bearer ${token}`)
        expect(logout.status).toBe(200)

        const after = await request(app)
            .get("/api/accounts/")
            .set("Authorization", `Bearer ${token}`)
        expect(after.status).toBe(401)
    })

    test("rejects requests without a token", async () => {
        const res = await request(app).get("/api/accounts/")

        expect(res.status).toBe(401)
    })
})
