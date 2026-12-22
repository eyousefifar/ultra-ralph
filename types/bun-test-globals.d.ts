import type * as BunTest from "bun:test";

declare global {
  const describe: typeof BunTest.describe;
  const xdescribe: typeof BunTest.xdescribe;
  const it: typeof BunTest.it;
  const test: typeof BunTest.test;
  const xit: typeof BunTest.xit;
  const xtest: typeof BunTest.xtest;
  const beforeAll: typeof BunTest.beforeAll;
  const beforeEach: typeof BunTest.beforeEach;
  const afterAll: typeof BunTest.afterAll;
  const afterEach: typeof BunTest.afterEach;
  const expect: typeof BunTest.expect;
  const vi: typeof BunTest.vi;
  const mock: typeof BunTest.mock;
  const spyOn: typeof BunTest.spyOn;
}
