const express = require("express")
const cookieParser = require("cookie-parser")
const helmet = require("helmet")
const cors = require("cors")
const swaggerUi = require("swagger-ui-express")
const swaggerSpec = require("./config/swagger")


const app = express()


app.use(helmet())
app.use(cors())
app.use(express.json({ limit: "10kb" }))
app.use(cookieParser())

/**
 * - Swagger API Documentation
 */
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec))

/**
 * - Routes required
 */
const authRouter = require("./routes/auth.routes")
const accountRouter = require("./routes/account.routes")
const transactionRoutes = require("./routes/transaction.routes")

/**
 * - Use Routes
 */

app.get("/", (req, res) => {
    res.redirect("/api-docs")
})

app.use("/api/auth", authRouter)
app.use("/api/accounts", accountRouter)
app.use("/api/transactions", transactionRoutes)

/**
 * - Global Error Handler
 */
app.use((err, req, res, next) => {
    console.error(err.stack)
    res.status(500).json({
        message: "Internal server error"
    })
})

module.exports = app