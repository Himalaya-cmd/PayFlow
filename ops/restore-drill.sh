#!/bin/sh
# Run INSIDE the disposable drill database service, never against the live database.
set -eu
test "$POSTGRES_USER" = provisioner
test "$POSTGRES_DB" = payflow
test "$1" = payflow-v1-drill
test "$PAYFLOW_DISPOSABLE" = "$1"
umask 077
directory=$(mktemp -d)
probe=restore_probe_$(date +%s)
export PGUSER=provisioner
verify() {
  psql -XAtq -d "$1" -v ON_ERROR_STOP=1 <<'SQL'
SELECT count(*) FROM schema_migrations;
SELECT count(*) FROM reconciliation_issues;
SELECT currency,sum(balance) FROM wallets GROUP BY currency ORDER BY currency;
SELECT count(*),sum(amount) FROM transactions;
SELECT count(*),sum(amount) FROM ledger_entries;
SELECT count(*) FROM payment_outbox;
SELECT count(*) FROM notifications;
SELECT count(*) FROM notification_dead_letters;
SELECT md5(string_agg(md5(row_to_json(e)::text),'' ORDER BY id)) FROM ledger_entries e;
SQL
}
verify payflow > "$directory/before"
pg_dump -Fc -d payflow -f "$directory/stage.dump"
createdb -O wallet_owner "$probe"
pg_restore -e -1 -d "$probe" "$directory/stage.dump"
verify "$probe" > "$directory/after"
cmp "$directory/before" "$directory/after"
test "$(psql -XAtq -d "$probe" -c 'SELECT count(*) FROM reconciliation_issues')" = 0
head -n 8 "$directory/after"
echo 'Restored schema, currency totals and ordered ledger fingerprint match'
dropdb "$probe"
unlink "$directory/stage.dump"
unlink "$directory/after"
unlink "$directory/before"
rmdir "$directory"
exit 0
