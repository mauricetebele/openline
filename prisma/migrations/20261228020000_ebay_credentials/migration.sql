-- eBay Sell API OAuth credentials.
CREATE TABLE "ebay_credentials" (
  "id" TEXT NOT NULL,
  "environment" TEXT NOT NULL DEFAULT 'production',
  "appId" TEXT NOT NULL,
  "certIdEnc" TEXT NOT NULL,
  "devId" TEXT,
  "ruName" TEXT NOT NULL,
  "refreshTokenEnc" TEXT,
  "refreshTokenExpiresAt" TIMESTAMP(3),
  "accessToken" TEXT,
  "accessTokenExpiresAt" TIMESTAMP(3),
  "scope" TEXT,
  "ebayUser" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "lastTestedAt" TIMESTAMP(3),
  "lastTestOk" BOOLEAN,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ebay_credentials_pkey" PRIMARY KEY ("id")
);
