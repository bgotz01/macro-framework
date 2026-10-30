-- CreateTable
CREATE TABLE "stock_universe" (
    "snapshot_date" TEXT NOT NULL,
    "ticker" TEXT NOT NULL,
    "company_name" TEXT,
    "cik" INTEGER,
    "sector" TEXT,
    "price" DOUBLE PRECISION,
    "shares_out" DOUBLE PRECISION,
    "market_cap" DOUBLE PRECISION,
    "rank" INTEGER NOT NULL,

    CONSTRAINT "stock_universe_pkey" PRIMARY KEY ("snapshot_date","ticker")
);

-- CreateTable
CREATE TABLE "stock_revenue_quarterly" (
    "ticker" TEXT NOT NULL,
    "period_end" TEXT NOT NULL,
    "fiscal_year" INTEGER,
    "fiscal_period" TEXT,
    "revenue" DOUBLE PRECISION NOT NULL,
    "source_tag" TEXT,
    "derived" BOOLEAN NOT NULL DEFAULT false,
    "filed" TEXT,

    CONSTRAINT "stock_revenue_quarterly_pkey" PRIMARY KEY ("ticker","period_end")
);

-- CreateTable
CREATE TABLE "stock_prices" (
    "ticker" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "close" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "stock_prices_pkey" PRIMARY KEY ("ticker","date")
);

-- CreateTable
CREATE TABLE "stock_growth_buckets" (
    "rebalance_date" TEXT NOT NULL,
    "ticker" TEXT NOT NULL,
    "yoy_growth" DOUBLE PRECISION,
    "basis_period" TEXT,
    "bucket" TEXT NOT NULL,

    CONSTRAINT "stock_growth_buckets_pkey" PRIMARY KEY ("rebalance_date","ticker")
);

-- CreateIndex
CREATE INDEX "stock_universe_snapshot_date_rank_idx" ON "stock_universe"("snapshot_date", "rank");

-- CreateIndex
CREATE INDEX "stock_universe_ticker_idx" ON "stock_universe"("ticker");

-- CreateIndex
CREATE INDEX "stock_revenue_quarterly_ticker_period_end_idx" ON "stock_revenue_quarterly"("ticker", "period_end");

-- CreateIndex
CREATE INDEX "stock_prices_date_idx" ON "stock_prices"("date");

-- CreateIndex
CREATE INDEX "stock_prices_ticker_date_idx" ON "stock_prices"("ticker", "date");

-- CreateIndex
CREATE INDEX "stock_growth_buckets_rebalance_date_bucket_idx" ON "stock_growth_buckets"("rebalance_date", "bucket");
