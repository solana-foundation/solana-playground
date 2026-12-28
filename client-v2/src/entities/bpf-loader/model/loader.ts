import { PublicKey } from "@solana/web3.js";

/** The upgradeable loader (loader v3), which owns every program the Playground deploys */
export const BPF_LOADER_UPGRADEABLE_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);

/** `UpgradeableLoaderState::size_of_buffer_metadata()` */
export const BUFFER_METADATA_LEN = 37;

/** `UpgradeableLoaderState::size_of_program()`: tag (4), program-data address (32) */
export const PROGRAM_ACCOUNT_LEN = 36;

/** `UpgradeableLoaderState::size_of_programdata_metadata()`: tag (4), slot (8), authority option (1 + 32) */
export const PROGRAM_DATA_METADATA_LEN = 45;
