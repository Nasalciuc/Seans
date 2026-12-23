#!/bin/bash
# Runs once, when the database server starts with an empty volume.
#
# One database per service and two roles for each: the owner runs migrations, the application
# only reads and writes rows. A service that is broken into cannot change its own tables and
# cannot even connect to the others.
set -euo pipefail

# The password comes from the secret the service itself uses, which is an address: there, special
# characters look like %40. Without secrets (local development), it is the name of the role.
password_of() {
  local role=$1 secret=/run/secrets/$2 encoded
  if [[ ! -r $secret ]]; then
    echo "$role"
    return
  fi
  encoded=$(sed -E 's#^[^:]+://[^:]+:([^@]+)@.*$#\1#' "$secret")
  # A backslash of its own is only a backslash.
  encoded=${encoded//\\/\\\\}
  printf '%b' "${encoded//%/\\x}"
}

for service in auth users notification catalog rating; do
  psql -v ON_ERROR_STOP=1 --quiet \
    --username "${POSTGRES_USER:-postgres}" --dbname postgres \
    -v db="$service" -v owner="${service}_owner" -v app="${service}_app" \
    -v owner_password="$(password_of "${service}_owner" "${service}_migrate_database_url")" \
    -v app_password="$(password_of "${service}_app" "${service}_database_url")" <<'SQL'
CREATE ROLE :"owner" LOGIN PASSWORD :'owner_password';
CREATE ROLE :"app" LOGIN PASSWORD :'app_password';
CREATE DATABASE :"db" OWNER :"owner";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"app";

\connect :"db"
ALTER SCHEMA public OWNER TO :"owner";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO :"app";
SQL
  echo "database $service is ready"
done
