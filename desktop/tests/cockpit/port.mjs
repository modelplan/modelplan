// SPDX-License-Identifier: MIT
// The cockpit WebKit specs' server port. preflight picks a free port per run and passes it as COCKPIT_TEST_PORT; CI and
// hand runs keep the fixed default.
export const port=Number(process.env.COCKPIT_TEST_PORT)||41783;
export const origin=`http://127.0.0.1:${port}`;
