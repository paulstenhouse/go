-- Migration: richer, still privacy-preserving click analytics.
-- ADD COLUMN only: the production Worker that predates this migration shares
-- the database and keeps working (it simply leaves these columns NULL).
--
-- browser_* / os_*: parsed server-side from the User-Agent header.
-- utm_*: UTM parameters from the incoming short-link request.
-- language: the preferred language tag from Accept-Language (e.g. "en-GB").
-- Still not stored: full IP, latitude/longitude, postal code.

ALTER TABLE analytics ADD COLUMN browser_name TEXT;
ALTER TABLE analytics ADD COLUMN browser_version TEXT;
ALTER TABLE analytics ADD COLUMN os_name TEXT;
ALTER TABLE analytics ADD COLUMN os_version TEXT;
ALTER TABLE analytics ADD COLUMN utm_source TEXT;
ALTER TABLE analytics ADD COLUMN utm_medium TEXT;
ALTER TABLE analytics ADD COLUMN utm_campaign TEXT;
ALTER TABLE analytics ADD COLUMN utm_term TEXT;
ALTER TABLE analytics ADD COLUMN utm_content TEXT;
ALTER TABLE analytics ADD COLUMN language TEXT;
