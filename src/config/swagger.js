const swaggerJsdoc = require("swagger-jsdoc");

const swaggerOptions = {
    definition: {
        openapi: "3.0.0",
        info: {
            title: "Banking Ledger Service API",
            version: "1.0.0",
            description: "A banking-style REST API with double-entry bookkeeping, JWT authentication, and MongoDB transactions.",
        },
        servers: [
            {
                url: process.env.BASE_URL || "http://localhost:3000",
                description: "API Server"
            }
        ],
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: "http",
                    scheme: "bearer",
                    bearerFormat: "JWT",
                    description: "Enter your JWT token"
                }
            }
        },
        paths: {
            // ── Auth ──────────────────────────────────────────
            "/api/auth/register": {
                post: {
                    tags: ["Auth"],
                    summary: "Register a new user",
                    requestBody: {
                        required: true,
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    required: ["name", "email", "password"],
                                    properties: {
                                        name: { type: "string", example: "Rahul" },
                                        email: { type: "string", example: "rahul@example.com" },
                                        password: { type: "string", example: "mypassword123" }
                                    }
                                }
                            }
                        }
                    },
                    responses: {
                        201: { description: "User registered successfully, returns user object and JWT token" },
                        422: { description: "User already exists with this email" },
                        500: { description: "Internal server error" }
                    }
                }
            },
            "/api/auth/login": {
                post: {
                    tags: ["Auth"],
                    summary: "Login and get JWT token",
                    requestBody: {
                        required: true,
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    required: ["email", "password"],
                                    properties: {
                                        email: { type: "string", example: "rahul@example.com" },
                                        password: { type: "string", example: "mypassword123" }
                                    }
                                }
                            }
                        }
                    },
                    responses: {
                        200: { description: "Login successful, returns user object and JWT token" },
                        401: { description: "Invalid email or password" },
                        500: { description: "Internal server error" }
                    }
                }
            },
            "/api/auth/logout": {
                post: {
                    tags: ["Auth"],
                    summary: "Logout and blacklist current token",
                    security: [{ bearerAuth: [] }],
                    responses: {
                        200: { description: "User logged out successfully, token is blacklisted" },
                        500: { description: "Internal server error" }
                    }
                }
            },

            // ── Accounts ──────────────────────────────────────
            "/api/accounts/": {
                post: {
                    tags: ["Accounts"],
                    summary: "Create a new account",
                    description: "Creates a new bank account for the logged-in user. Each user can have multiple accounts.",
                    security: [{ bearerAuth: [] }],
                    responses: {
                        201: { description: "Account created successfully" },
                        401: { description: "Unauthorized — token missing or invalid" },
                        500: { description: "Internal server error" }
                    }
                },
                get: {
                    tags: ["Accounts"],
                    summary: "Get all accounts of logged-in user",
                    security: [{ bearerAuth: [] }],
                    responses: {
                        200: { description: "Returns array of user's accounts" },
                        401: { description: "Unauthorized — token missing or invalid" },
                        500: { description: "Internal server error" }
                    }
                }
            },
            "/api/accounts/balance/{accountId}": {
                get: {
                    tags: ["Accounts"],
                    summary: "Get account balance",
                    description: "Balance is computed from ledger entries (total credits − total debits), never stored directly.",
                    security: [{ bearerAuth: [] }],
                    parameters: [
                        {
                            name: "accountId",
                            in: "path",
                            required: true,
                            schema: { type: "string" },
                            description: "MongoDB ObjectId of the account"
                        }
                    ],
                    responses: {
                        200: { description: "Returns accountId and computed balance" },
                        401: { description: "Unauthorized — token missing or invalid" },
                        404: { description: "Account not found" },
                        500: { description: "Internal server error" }
                    }
                }
            },

            // ── Transactions ──────────────────────────────────
            "/api/transactions/": {
                post: {
                    tags: ["Transactions"],
                    summary: "Transfer money between accounts",
                    description: "Creates a double-entry bookkeeping transaction: DEBIT on sender, CREDIT on receiver. Uses MongoDB ACID sessions. Idempotency key prevents duplicate transfers.",
                    security: [{ bearerAuth: [] }],
                    requestBody: {
                        required: true,
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    required: ["fromAccount", "toAccount", "amount", "idempotencyKey"],
                                    properties: {
                                        fromAccount: { type: "string", description: "Sender's account ID", example: "67d8c3d4e5f6a7b8c9d0e1f2" },
                                        toAccount: { type: "string", description: "Receiver's account ID", example: "67d8d4e5f6a7b8c9d0e1f2a3" },
                                        amount: { type: "integer", description: "Amount to transfer in minor units, e.g. paise (min 1)", example: 2000 },
                                        idempotencyKey: { type: "string", description: "Unique key to prevent duplicate transactions (use UUID)", example: "txn-001-unique" }
                                    }
                                }
                            }
                        }
                    },
                    responses: {
                        201: { description: "Transaction completed successfully" },
                        200: { description: "Transaction already processed (idempotency)" },
                        400: { description: "Validation error, insufficient balance, or inactive accounts" },
                        401: { description: "Unauthorized — token missing or invalid" },
                        500: { description: "Internal server error" }
                    }
                }
            },
            "/api/transactions/system/initial-funds": {
                post: {
                    tags: ["Transactions (System)"],
                    summary: "Add initial funds to an account (System User only)",
                    description: "Only accessible by system users (systemUser: true in DB). Injects initial funds into a user's account using double-entry bookkeeping.",
                    security: [{ bearerAuth: [] }],
                    requestBody: {
                        required: true,
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    required: ["toAccount", "amount", "idempotencyKey"],
                                    properties: {
                                        toAccount: { type: "string", description: "Account to fund", example: "67d8c3d4e5f6a7b8c9d0e1f2" },
                                        amount: { type: "integer", description: "Amount to add in minor units, e.g. paise (min 1)", example: 10000 },
                                        idempotencyKey: { type: "string", description: "Unique key", example: "init-fund-001" }
                                    }
                                }
                            }
                        }
                    },
                    responses: {
                        201: { description: "Initial funds transaction completed" },
                        400: { description: "Invalid account or validation error" },
                        401: { description: "Unauthorized — token missing or invalid" },
                        403: { description: "Forbidden — not a system user" },
                        500: { description: "Internal server error" }
                    }
                }
            }
        }
    },
    apis: []
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);

module.exports = swaggerSpec;
