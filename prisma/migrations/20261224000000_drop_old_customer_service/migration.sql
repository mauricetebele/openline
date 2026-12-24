-- Eliminate the old Customer Service (cs_cases) feature — superseded by Maximus (CS Beta).
DROP TABLE IF EXISTS "cs_case_messages";
DROP TABLE IF EXISTS "cs_cases";
DROP TYPE IF EXISTS "CsCaseStatus";
