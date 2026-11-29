import { test } from "node:test";
import assert from "node:assert/strict";
import { dbError, ownerError, ownerErrorMessage } from "../src/lib/owner/access";

const body = async (r: Response) => (await r.json()) as { error: string; detail?: string };

test("ownerError: a unique violation answers fixed text, never the Postgres message or the record's values", async () => {
  const pg = { code: "23505", message: 'duplicate key value violates unique constraint "expense_pkey" Key (id)=(abc) already exists.' };
  const r = ownerError(dbError(pg), 409);
  assert.equal(r.status, 409);
  const { error, detail } = await body(r);
  assert.equal(error, "That record already exists.");
  assert.ok(!/duplicate|constraint|expense_pkey|abc/.test(error));
  assert.equal(detail, undefined, "no detail outside the test backend");
});

test("ownerError: each SQLSTATE family maps to its own fixed message", () => {
  assert.equal(dbError({ code: "23503", message: 'insert or update on table "x" violates foreign key' }).message, "That refers to a record that no longer exists.");
  assert.match(dbError({ code: "23514", message: 'new row for relation "expense" violates check constraint "amount_positive"' }).message, /aren't valid/);
  assert.match(dbError({ code: "22P02", message: 'invalid input syntax for type uuid: "zzz"' }).message, /aren't valid/);
  assert.equal(dbError({ code: "42501", message: 'new row violates row-level security policy for table "expense"' }).message, "You don't have access to that.");
  assert.match(dbError({ code: "40001", message: "could not serialize access" }).message, /Reload and try again/);
  assert.equal(dbError({ code: "XX000", message: "internal error at pg_catalog" }).message, "Could not complete that request.");
  assert.equal(dbError(null).message, "Could not complete that request.");
});

test("ownerError: an authored P0001 message from our own function is kept, an internal-looking one is not", () => {
  assert.equal(dbError({ code: "P0001", message: "Reload the expense before deleting." }).message, "Reload the expense before deleting.");
  assert.equal(dbError({ code: "P0001", message: 'column "secret" does not exist' }).message, "Could not complete that request.");
});

test("ownerError: a plain Error carrying database text is replaced; authored validation text passes", async () => {
  assert.equal(ownerErrorMessage(new Error('relation "public.expense" does not exist')), "Could not complete that request.");
  assert.equal(ownerErrorMessage(new Error("Choose a valid reporting period.")), "Choose a valid reporting period.");
  assert.equal(ownerErrorMessage({ message: "violates" }), "Could not complete that request.");
  const r = ownerError(new RangeError("Upload at most 25 MB."));
  assert.equal(r.status, 413);
  assert.equal((await body(r)).error, "Upload at most 25 MB.");
});

test("ownerError: the raw database text is exposed only on the test backend", async () => {
  process.env.EXPOSE_SERVER_ERRORS = "1";
  try {
    const { error, detail } = await body(ownerError(dbError({ code: "23505", message: "duplicate key value" }), 409));
    assert.equal(error, "That record already exists.");
    assert.equal(detail, "duplicate key value");
  } finally {
    delete process.env.EXPOSE_SERVER_ERRORS;
  }
});
