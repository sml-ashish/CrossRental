-- Follow-up to remove_quotation_validity: an edited copy of an email template
-- may still print the validity line, and the quotation-expiry alert setting
-- has nothing left to drive.
UPDATE "EmailTemplate"
SET "bodyHtml" = regexp_replace("bodyHtml", E'\\n?[^\\n]*\\{\\{\\s*validityDate\\s*\\}\\}[^\\n]*', '', 'g'),
    "subject" = regexp_replace("subject", E'\\s*\\{\\{\\s*validityDate\\s*\\}\\}', '', 'g')
WHERE "bodyHtml" ~ '\{\{\s*validityDate\s*\}\}' OR "subject" ~ '\{\{\s*validityDate\s*\}\}';

DELETE FROM "app_settings" WHERE "key" = 'ALERT_QUOTATION_EXPIRY_DAYS';
