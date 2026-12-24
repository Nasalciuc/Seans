#!/bin/bash
# Runs once, when the database server starts with an empty volume.
#
# One database per service and two roles for each: the owner runs migrations, the application
# only reads and writes rows. A service that is broken into cannot change its own tables and
# cannot even connect to the others.
set -euo pipefail

# Puts the password of a role into a variable. It comes from the secret the service itself uses,
# which is an address: there, special characters look like %40, and a % like %25. Without secrets
# (local development), it is the name of the role.
read_password() { # variable, role, secret
  local file=/run/secrets/$3 encoded
  if [[ ! -r $file ]]; then
    printf -v "$1" '%s' "$2"
    return
  fi
  if ! [[ $(<"$file") =~ ^[a-z]+://[^:@/?]+:(([^@/?%]|%[[:xdigit:]]{2})+)@[^?]+$ ]]; then
    echo "$3 has to look like postgres://role:password@host/database, with %25 for a %" >&2
    exit 1
  fi
  # A backslash of its own is only a backslash.
  encoded=${BASH_REMATCH[1]//\\/\\\\}
  printf -v "$1" '%b' "${encoded//%/\\x}"
}

for service in auth users notification catalog rating; do
  read_password owner_password "${service}_owner" "${service}_migrate_database_url"
  read_password app_password "${service}_app" "${service}_database_url"
  psql -v ON_ERROR_STOP=1 --quiet \
    --username "${POSTGRES_USER:-postgres}" --dbname postgres \
    -v db="$service" -v owner="${service}_owner" -v app="${service}_app" \
    -v owner_password="$owner_password" -v app_password="$app_password" <<'SQL'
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
