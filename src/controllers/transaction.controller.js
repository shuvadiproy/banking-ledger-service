const transactionModel = require("../models/transaction.model")
const ledgerModel = require("../models/ledger.model")
const accountModel = require("../models/account.model")
const emailService = require("../services/email.service")
const mongoose = require("mongoose")

/**
 * Concurrent transfers from the same account abort with a transient
 * write conflict (see the account `version` bump below) — retry a few
 * times before giving up.
 */
const MAX_TRANSFER_ATTEMPTS = 3

function isTransientTransactionError(error) {
    return Array.isArray(error?.errorLabels) && error.errorLabels.includes("TransientTransactionError")
}

function isDuplicateKeyError(error) {
    return error?.code === 11000 || error?.cause?.code === 11000
}

/**
 * - Create a new transaction
 * - Amounts are integers in minor units (e.g. paise), never floats
 * THE 10-STEP TRANSFER FLOW:
     * 1. Validate request
     * 2. Validate idempotency key
     * 3. Check account status
     * 4. Start MongoDB session
     * 5. Derive sender balance from ledger (inside session)
     * 6. Create transaction (PENDING)
     * 7. Create DEBIT ledger entry
     * 8. Create CREDIT ledger entry
     * 9. Mark transaction COMPLETED & commit session
     * 10. Send email notification
 */

async function createTransaction(req, res) {
    try {
        /**
         * 1. Validate request
         */
        const { fromAccount, toAccount, amount, idempotencyKey } = req.body

        if (!fromAccount || !toAccount || !amount || !idempotencyKey) {
            return res.status(400).json({
                message: "FromAccount, toAccount, amount and idempotencyKey are required"
            })
        }

        if (!Number.isInteger(amount) || amount <= 0) {
            return res.status(400).json({
                message: "Amount must be a positive integer in minor units (e.g. paise)"
            })
        }

        if (fromAccount === toAccount) {
            return res.status(400).json({
                message: "Cannot transfer to the same account"
            })
        }

        const fromUserAccount = await accountModel.findOne({
            _id: fromAccount,
        })

        const toUserAccount = await accountModel.findOne({
            _id: toAccount,
        })

        if (!fromUserAccount || !toUserAccount) {
            return res.status(400).json({
                message: "Invalid fromAccount or toAccount"
            })
        }

        /**
         * 1b. Verify fromAccount belongs to the logged-in user
         */
        if (fromUserAccount.user.toString() !== req.user._id.toString()) {
            return res.status(403).json({
                message: "You can only transfer from your own account"
            })
        }

        /**
         * 1c. Both accounts must use the same currency
         */
        if (fromUserAccount.currency !== toUserAccount.currency) {
            return res.status(400).json({
                message: `Currency mismatch: cannot transfer ${fromUserAccount.currency} to a ${toUserAccount.currency} account`
            })
        }

        /**
         * 2. Validate idempotency key
         */

        const isTransactionAlreadyExists = await transactionModel.findOne({
            idempotencyKey: idempotencyKey
        })

        if (isTransactionAlreadyExists) {
            if (isTransactionAlreadyExists.status === "COMPLETED") {
                return res.status(200).json({
                    message: "Transaction already processed",
                    transaction: isTransactionAlreadyExists
                })
            }

            if (isTransactionAlreadyExists.status === "PENDING") {
                return res.status(200).json({
                    message: "Transaction is still processing",
                })
            }

            if (isTransactionAlreadyExists.status === "FAILED") {
                return res.status(500).json({
                    message: "Transaction processing failed, please retry"
                })
            }

            if (isTransactionAlreadyExists.status === "REVERSED") {
                return res.status(500).json({
                    message: "Transaction was reversed, please retry"
                })
            }
        }

        /**
         * 3. Check account status
         */

        if (fromUserAccount.status !== "ACTIVE" || toUserAccount.status !== "ACTIVE") {
            return res.status(400).json({
                message: "Both fromAccount and toAccount must be ACTIVE to process transaction"
            })
        }

        /**
         * 4. Start MongoDB session (retried on transient write conflicts)
         */
        let transaction;
        for (let attempt = 1; ; attempt++) {
            const session = await mongoose.startSession()
            session.startTransaction()

            try {
                /**
                 * 4b. Touch the sender account inside the session. Two concurrent
                 * transfers from the same account both update this document, so
                 * one of them aborts with a write conflict instead of both
                 * passing the balance check below.
                 */
                await accountModel.findOneAndUpdate(
                    { _id: fromAccount },
                    { $inc: { version: 1 } },
                    { session }
                )

                /**
                 * 5. Derive sender balance from ledger (inside session to prevent race condition)
                 */
                const balance = await fromUserAccount.getBalance(session)

                if (balance < amount) {
                    await session.abortTransaction()
                    session.endSession()
                    return res.status(400).json({
                        message: `Insufficient balance. Current balance is ${balance}. Requested amount is ${amount}`
                    })
                }

                /**
                 * 6. Create transaction (PENDING)
                 */
                transaction = (await transactionModel.create([ {
                    fromAccount,
                    toAccount,
                    amount,
                    idempotencyKey,
                    status: "PENDING"
                } ], { session }))[ 0 ]

                /**
                 * 7. Create DEBIT ledger entry
                 */
                await ledgerModel.create([ {
                    account: fromAccount,
                    amount: amount,
                    transaction: transaction._id,
                    type: "DEBIT"
                } ], { session })

                /**
                 * 8. Create CREDIT ledger entry
                 */
                await ledgerModel.create([ {
                    account: toAccount,
                    amount: amount,
                    transaction: transaction._id,
                    type: "CREDIT"
                } ], { session })

                /**
                 * 9. Mark transaction COMPLETED & commit session
                 */
                transaction = await transactionModel.findOneAndUpdate(
                    { _id: transaction._id },
                    { status: "COMPLETED" },
                    { session, new: true }
                )

                await session.commitTransaction()
                session.endSession()
                break
            } catch (error) {
                await session.abortTransaction().catch(() => {})
                session.endSession()

                /**
                 * A concurrent request with the same idempotency key won the
                 * race — return its result instead of an error.
                 */
                if (isDuplicateKeyError(error)) {
                    const existingTransaction = await transactionModel.findOne({ idempotencyKey })
                    return res.status(200).json({
                        message: "Transaction already processed",
                        transaction: existingTransaction
                    })
                }

                if (isTransientTransactionError(error) && attempt < MAX_TRANSFER_ATTEMPTS) {
                    continue
                }

                return res.status(400).json({
                    message: "Transaction failed due to an internal issue, please retry after sometime",
                })
            }
        }

        /**
         * 10. Send email notification (fire-and-forget, don't block the response)
         */
        emailService.sendTransactionEmail(req.user.email, req.user.name, amount, toAccount).catch(() => {})

        return res.status(201).json({
            message: "Transaction completed successfully",
            transaction: transaction
        })
    } catch (error) {
        return res.status(500).json({
            message: "Internal server error"
        })
    }
}

async function createInitialFundsTransaction(req, res) {
    try {
        const { toAccount, amount, idempotencyKey } = req.body

        if (!toAccount || !amount || !idempotencyKey) {
            return res.status(400).json({
                message: "toAccount, amount and idempotencyKey are required"
            })
        }

        if (!Number.isInteger(amount) || amount <= 0) {
            return res.status(400).json({
                message: "Amount must be a positive integer in minor units (e.g. paise)"
            })
        }

        const isTransactionAlreadyExists = await transactionModel.findOne({
            idempotencyKey: idempotencyKey
        })

        if (isTransactionAlreadyExists) {
            return res.status(200).json({
                message: "Transaction already processed",
                transaction: isTransactionAlreadyExists
            })
        }

        const toUserAccount = await accountModel.findOne({
            _id: toAccount,
        })

        if (!toUserAccount) {
            return res.status(400).json({
                message: "Invalid toAccount"
            })
        }

        const fromUserAccount = await accountModel.findOne({
            user: req.user._id
        })

        if (!fromUserAccount) {
            return res.status(400).json({
                message: "System user account not found"
            })
        }

        if (fromUserAccount.currency !== toUserAccount.currency) {
            return res.status(400).json({
                message: `Currency mismatch: cannot transfer ${fromUserAccount.currency} to a ${toUserAccount.currency} account`
            })
        }

        const session = await mongoose.startSession()
        session.startTransaction()

        try {
            let transaction = (await transactionModel.create([ {
                fromAccount: fromUserAccount._id,
                toAccount,
                amount,
                idempotencyKey,
                status: "PENDING"
            } ], { session }))[ 0 ]

            await ledgerModel.create([ {
                account: fromUserAccount._id,
                amount: amount,
                transaction: transaction._id,
                type: "DEBIT"
            } ], { session })

            await ledgerModel.create([ {
                account: toAccount,
                amount: amount,
                transaction: transaction._id,
                type: "CREDIT"
            } ], { session })

            transaction = await transactionModel.findOneAndUpdate(
                { _id: transaction._id },
                { status: "COMPLETED" },
                { session, new: true }
            )

            await session.commitTransaction()
            session.endSession()

            return res.status(201).json({
                message: "Initial funds transaction completed successfully",
                transaction: transaction
            })
        } catch (error) {
            await session.abortTransaction().catch(() => {})
            session.endSession()

            if (isDuplicateKeyError(error)) {
                const existingTransaction = await transactionModel.findOne({ idempotencyKey })
                return res.status(200).json({
                    message: "Transaction already processed",
                    transaction: existingTransaction
                })
            }

            return res.status(400).json({
                message: "Initial funds transaction failed, please retry"
            })
        }
    } catch (error) {
        return res.status(500).json({
            message: "Internal server error"
        })
    }
}

module.exports = {
    createTransaction,
    createInitialFundsTransaction
}
