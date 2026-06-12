const mongoose = require("mongoose")
const { MongoMemoryReplSet } = require("mongodb-memory-server")

let replSet

/**
 * MongoDB sessions/transactions require a replica set, so a plain
 * in-memory mongod is not enough.
 */
async function connect() {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
    await mongoose.connect(replSet.getUri())

    // Build indexes up front so unique constraints (e.g. idempotencyKey)
    // are enforced from the first insert.
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
}

async function disconnect() {
    await mongoose.disconnect()
    if (replSet) {
        await replSet.stop()
    }
}

module.exports = { connect, disconnect }
