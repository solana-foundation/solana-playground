import { fetchScanWith } from "@/entities/cluster";

import { PgCommon } from "../common";
import { PgConnection } from "../connection";
import type { PgWeb3 } from "../web3";
import { getAnchorProgram } from "./program";

/**
 * Fetch the given on-chain account.
 *
 * @param accountName name of the account
 * @param address public key of the account
 * @returns the account
 */
export const fetchAccount = async (
  accountName: string,
  address: PgWeb3.PublicKey
) => {
  const account = getAccountClient(accountName, PgConnection.current);
  return await account.fetch(address);
};

/**
 * Fetch all of the accounts that match the account type.
 *
 * @param accountName name of the account
 * @returns the all accounts
 * @throws UnservedMethodError when the RPC does not serve the scan
 */
export const fetchAllAccounts = async (accountName: string) => {
  return await fetchScanWith("getProgramAccounts")(PgConnection.current)(
    (connection) => getAccountClient(accountName, connection).all()
  );
};

/**
 * Get account builder client for the given `accountName`.
 *
 * @param accountName name of the account
 * @param connection connection the client reads through
 * @returns the account builder client
 */
const getAccountClient = (
  accountName: string,
  connection: PgWeb3.Connection
) => {
  const program = getAnchorProgram({ connection });
  return program.account[PgCommon.toCamelCase(accountName)];
};
