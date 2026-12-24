#!/bin/sh
# Runs once, when the database volume is first created.
set -eu
psql -v ON_ERROR_STOP=1 -v owner_pw="$OWNER_PASSWORD" -v app_pw="$APP_PASSWORD" -U postgres <<'SQL'
create role ca_owner login password :'owner_pw';
create role ca_app login password :'app_pw';
create database ca owner ca_owner;
SQL
