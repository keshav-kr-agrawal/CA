#!/bin/sh
# Runs each test file in its own process against its own database.
exec node --test --test-concurrency="${TEST_JOBS:-4}" test/*.test.ts
