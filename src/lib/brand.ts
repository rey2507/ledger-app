/**
 * The product's display name — the single place to change it.
 *
 * "Ledger App" is a *working* name, not a brand decision. When the real name
 * arrives, change PRODUCT_NAME here and the wordmarks, page titles, metadata,
 * assistant labels, SMS copy and Truecaller consent name all follow.
 *
 * Deliberately NOT derived from this constant, because renaming them would break
 * live sessions or stored data:
 *   - the `khata_session`, `khata_theme` and `khata_locale` cookies,
 *   - every `KHATA_*` environment variable,
 *   - the `ledger.db` file and all database objects,
 *   - internal identifiers such as `__khataDriver` and the `[khata]` log prefix.
 *
 * Strings that *inflect* the name (e.g. a possessive or a translated verb form)
 * are built from it with template literals in `lib/i18n/*`, so they stay in one
 * place per language rather than being scattered through components.
 */
export const PRODUCT_NAME = "Ledger App";
