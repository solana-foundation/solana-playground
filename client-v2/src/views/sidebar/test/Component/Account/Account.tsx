import { RiErrorWarningFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Collapsible } from "@solana/ui/collapsible";
import type { FC } from "react";
import { useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { isPlainRefusal } from "@/shared/lib/plain-refusal";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { SpinnerWithBg } from "../../../../../components/Loading";
import SearchBar from "../../../../../components/SearchBar";
import { useWallet } from "../../../../../hooks";
import { PgCommon, PgWeb3 } from "../../../../../utils";
import { PgProgramInteraction } from "../../../../../utils/program-interaction";
import CodeResult from "../CodeResult";
import InputLabel from "../InputLabel";
import Interaction from "../Interaction";

interface AccountProps {
  accountName: string;
}

const Account: FC<React.PropsWithChildren<AccountProps>> = ({
  accountName,
}) => {
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState(false);
  const [fetchedData, setFetchedData] = useState<object>();
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchOneLoading, setFetchOneLoading] = useState(false);
  const [fetchAllLoading, setFetchAllLoading] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);

  const wallet = useWallet();

  const createFetch = (
    cb: () => Promise<NonNullable<typeof fetchedData>>,
    setLoading: typeof setFetchOneLoading
  ) => {
    return async () => {
      setLoading(true);
      try {
        const data = await PgCommon.transition(cb());
        setFetchedData(data);
        setFetchError(null);
      } catch (e: any) {
        if (e.message.startsWith("Account does not exist")) {
          setFetchError("Account does not exist");
        } else if (e.message === "Invalid account discriminator") {
          setFetchError(`Given account is not type ${accountName}`);
        } else if (isPlainRefusal(e)) {
          setFetchError(e.message);
        } else {
          setFetchError(`Unknown error: ${e.message}`);
        }
      } finally {
        setLoading(false);
        setResultOpen(true);
      }
    };
  };

  const fetchOne = createFetch(() => {
    return PgProgramInteraction.fetchAccount(
      accountName,
      new PgWeb3.PublicKey(address)
    );
  }, setFetchOneLoading);

  const fetchAll = createFetch(
    () => PgProgramInteraction.fetchAllAccounts(accountName),
    setFetchAllLoading
  );

  return (
    <Interaction name={accountName}>
      <div className="my-xs">
        <InputLabel name="address" type="publicKey" />
        <SearchBar
          value={address}
          onChange={(ev) => setAddress(ev.target.value)}
          error={addressError}
          setError={setAddressError}
          validator={PgCommon.isPk}
        />
      </div>

      <div className="flex flex-wrap gap-2xs">
        <AsyncButton
          variant="tertiary"
          onClick={fetchOne}
          onError={reportButtonFailure("fetch the account")}
          disabled={!wallet || fetchAllLoading || !address || addressError}
        >
          Fetch
        </AsyncButton>
        <AsyncButton
          variant="tertiary"
          onClick={fetchAll}
          onError={reportButtonFailure("fetch the accounts")}
          disabled={!wallet || fetchOneLoading}
        >
          Fetch All
        </AsyncButton>
      </div>

      {(fetchedData || fetchError) && (
        <div className="mt-lg w-full">
          <Collapsible.Root
            open={resultOpen}
            onOpenChange={(next) => setResultOpen(next)}
          >
            <Collapsible.Trigger>Result</Collapsible.Trigger>
            <Collapsible.Panel>
              <div className="pt-xs">
                {/* The old kit's overlay: `PgView` toggles its loading class
                    from outside, so it stays until that moves */}
                <SpinnerWithBg loading={fetchOneLoading || fetchAllLoading}>
                  {fetchError ? (
                    <Alert.Root role="alert" data-slot="callout" tone="danger">
                      <RiErrorWarningFill aria-hidden />
                      <Alert.Description className="type-body-sm">
                        {fetchError}
                      </Alert.Description>
                    </Alert.Root>
                  ) : (
                    <CodeResult>{PgCommon.prettyJSON(fetchedData!)}</CodeResult>
                  )}
                </SpinnerWithBg>
              </div>
            </Collapsible.Panel>
          </Collapsible.Root>
        </div>
      )}
    </Interaction>
  );
};

export default Account;
