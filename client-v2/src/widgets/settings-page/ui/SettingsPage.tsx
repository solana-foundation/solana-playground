import {
  RiCodeSSlashFill,
  RiCodeSSlashLine,
  RiFolderDownloadFill,
  RiFolderDownloadLine,
  RiFolderFill,
  RiFolderLine,
  RiGithubLine,
  RiGlobalFill,
  RiGlobalLine,
  RiHammerFill,
  RiHammerLine,
  RiKeyboardFill,
  RiKeyboardLine,
  RiMessage2Fill,
  RiMessage2Line,
  RiPaletteFill,
  RiPaletteLine,
  RiSettings3Fill,
  RiSettings3Line,
  RiWallet3Fill,
  RiWallet3Line,
} from "@remixicon/react";
import { icon } from "@solana/ui/icon";
import { Link } from "@solana/ui/link";
import type { ReactNode } from "react";
import { useState, useSyncExternalStore } from "react";

import { useSelectedConnection } from "@/entities/cluster";
import { useBlockExplorer, useProgramInfo, useWallet } from "@/hooks";
import { AsyncButton } from "@/shared/ds/async-button";
import { useOnline } from "@/shared/lib/hooks/use-online";
import { useViewport } from "@/shared/lib/hooks/use-viewport";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import type {
  SettingsExit,
  SettingsFocus,
} from "@/shared/lib/settings-request";
import { PgCommon, PgProgramInfo, PgSettings, PgView } from "@/utils";
import {
  ImportFs,
  ImportGithub,
  isImported,
} from "@/views/sidebar/explorer/Component/Modals";

import type { GroupId, SectionId, SettingRow } from "../model/sections";
import {
  ANALYTICS_ROW,
  GROUPS,
  helpOn,
  SECTION_DESCRIPTIONS,
  SECTION_ORDER,
  sectionTitle,
  settingRows,
} from "../model/sections";
import { settingsTelemetry } from "../model/telemetry";
import AssistantKey from "./AssistantKey";
import AssistantSources from "./AssistantSources";
import type { HostedModel } from "./BaseAssistantStatus";
import BaseAssistantStatus from "./BaseAssistantStatus";
import BaseSettingRow from "./BaseSettingRow";
import BaseSettingsCard from "./BaseSettingsCard";
import type { SettingsSection } from "./BaseSettingsPage";
import BaseSettingsPage from "./BaseSettingsPage";
import BaseShortcuts from "./BaseShortcuts";
import CodeSample from "./CodeSample";
import ExportProject, { useExportRowCopy } from "./ExportProject";
import NetworkSection from "./NetworkSection";
import { SettingControl } from "./SettingControl";
import SettingsBoundary from "./SettingsBoundary";

const NETWORK: SectionId = "network";

/** The id the Analytics row's label points at, handed to the switch */
const ANALYTICS_CONTROL_ID = "setting-analytics";

type Row = SettingRow<typeof PgSettings.all[number]>;

const NetworkIcon = icon(RiGlobalLine, RiGlobalFill);
const AssistantIcon = icon(RiMessage2Line, RiMessage2Fill);
const EditorIcon = icon(RiCodeSSlashLine, RiCodeSSlashFill);
const BuildIcon = icon(RiHammerLine, RiHammerFill);
const WalletIcon = icon(RiWallet3Line, RiWallet3Fill);
const AppearanceIcon = icon(RiPaletteLine, RiPaletteFill);
const ShortcutsIcon = icon(RiKeyboardLine, RiKeyboardFill);
const ProjectIcon = icon(RiFolderLine, RiFolderFill);
const AdvancedIcon = icon(RiSettings3Line, RiSettings3Fill);
const ImportIcon = icon(RiFolderDownloadLine, RiFolderDownloadFill);

const ICONS: Record<SectionId, ReactNode> = {
  network: <NetworkIcon aria-hidden />,
  assistant: <AssistantIcon aria-hidden />,
  editor: <EditorIcon aria-hidden />,
  build: <BuildIcon aria-hidden />,
  wallet: <WalletIcon aria-hidden />,
  appearance: <AppearanceIcon aria-hidden />,
  shortcuts: <ShortcutsIcon aria-hidden />,
  project: <ProjectIcon aria-hidden />,
  advanced: <AdvancedIcon aria-hidden />,
};

/** Settings whose few values read better side by side than in a select */
const SEGMENTED = new Set(["editor.keybinding"]);

/** What the Editor section says on a phone, where Vim keys need a keyboard */
const PHONE_EDITOR_NOTE = "Vim key bindings need a hardware keyboard.";

interface SettingsPageProps {
  focus: SettingsFocus;
  /** Whether the hosted model answers, as the assistant's probe says */
  hosted: HostedModel;
  /** The hosted model's name, when the deployment says which model it is */
  hostedName?: string;
  /** The model chat uses on the user's own key, while one is connected */
  ownKey?: string;
  /** Ask the hosted model again: the Try again on its row */
  onRetryHosted: () => Promise<unknown>;
  /** The Analytics switch for the control id the row's label points at. It comes from `widgets/observability`, and widgets do not import each other, so the app hands it in */
  renderAnalytics: (controlId: string) => ReactNode;
  /** ⌘, is the key's own, handled where it is bound */
  onClose: (via: Exclude<SettingsExit, "key">) => void;
}

const subscribeToModals = (onChange: () => void) =>
  PgView.onDidChangeModals(onChange).dispose;

/**
 * `BaseSettingsPage` on the live settings, in the designed sections (Spec 07):
 * the network chips, the hosted model, every row of `PgSettings.all` under its
 * designed label on cards by group, the shortcuts, the project's export and
 * imports, and the user's key last, in Advanced. Mounted only while the
 * settings are open.
 */
const LiveSettingsPage = ({
  focus,
  hosted,
  hostedName,
  ownKey,
  onRetryHosted,
  renderAnalytics,
  onClose,
}: SettingsPageProps) => {
  const phone = useViewport() === "phone";
  const online = useOnline();
  const { cluster } = useSelectedConnection();
  const [current, setCurrent] = useState<SectionId>(NETWORK);

  // A modal opened from the page (Import from GitHub or files, a setting's
  // Custom value) owns Escape while any is up
  const modalOpen = useSyncExternalStore(
    subscribeToModals,
    () => PgView.getOpenModals().length > 0
  );

  const rows = settingRows(PgSettings.all);
  const rowOf = ({ setting, label, help, tag, disabled, notReady }: Row) => {
    const controlId = `setting-${setting.id}`;
    const note =
      phone && setting.id === "editor.keybinding"
        ? PHONE_EDITOR_NOTE
        : helpOn(cluster, { setting, help });
    const row = (
      <BaseSettingRow
        key={setting.id}
        name={label}
        description={note}
        tag={tag}
        controlId={controlId}
        control={
          <SettingControl
            {...setting}
            name={label}
            controlId={controlId}
            segmented={SEGMENTED.has(setting.id)}
            disabled={disabled}
            notReady={notReady}
          />
        }
        // A switch or a few side by side fit beside the text
        small={!setting.values || SEGMENTED.has(setting.id)}
        phone={phone}
      />
    );
    if (setting.id !== "ui.font") return row;
    // A font is easier to pick when it shows; one cell, so no hairline
    // between the row and its sample
    return (
      <div key={setting.id}>
        {row}
        <CodeSample setting={setting} />
      </div>
    );
  };

  /** A section's rows, one card per run of rows in the same group */
  const cardsOf = (id: SectionId, links?: ReactNode) => {
    const runs: { group?: GroupId; rows: Row[] }[] = [];
    for (const row of rows.get(id) ?? []) {
      const last = runs.at(-1);
      if (last && last.group === row.group) last.rows.push(row);
      else runs.push({ group: row.group, rows: [row] });
    }
    return runs.map(({ group, rows: run }) => (
      <BaseSettingsCard key={group ?? "rows"} title={group && GROUPS[group]}>
        {run.map(rowOf)}
        {group === "links" && links}
      </BaseSettingsCard>
    ));
  };

  const content: Record<SectionId, ReactNode> = {
    network: (
      <>
        <BaseSettingsCard>
          <NetworkSection />
        </BaseSettingsCard>
        {cardsOf("network", <ExplorerLinks phone={phone} />)}
      </>
    ),
    assistant: (
      <>
        <BaseSettingsCard>
          <BaseAssistantStatus
            hosted={hosted}
            hostedName={hostedName}
            ownKey={ownKey}
            online={online}
            onRetry={onRetryHosted}
            phone={phone}
          />
        </BaseSettingsCard>
        <AssistantSources />
      </>
    ),
    editor: cardsOf("editor"),
    build: cardsOf("build"),
    wallet: cardsOf("wallet"),
    appearance: cardsOf("appearance"),
    shortcuts: <BaseShortcuts mac={PgCommon.getOS() === "MacOS"} />,
    project: (
      <BaseSettingsCard>
        <Project phone={phone} onImported={() => onClose("import")} />
      </BaseSettingsCard>
    ),
    advanced: (
      <>
        {cardsOf("advanced")}
        <BaseSettingsCard>
          <BaseSettingRow
            name={ANALYTICS_ROW.label}
            description={ANALYTICS_ROW.help}
            controlId={ANALYTICS_CONTROL_ID}
            control={renderAnalytics(ANALYTICS_CONTROL_ID)}
            small
            phone={phone}
          />
        </BaseSettingsCard>
        <BaseSettingsCard title={GROUPS.key}>
          <AssistantKey
            phone={phone}
            ownKey={ownKey}
            isHostedAvailable={hosted === "present"}
          />
        </BaseSettingsCard>
      </>
    ),
  };

  const sections: SettingsSection<SectionId>[] = SECTION_ORDER.filter(
    // A phone has no keyboard for the shortcuts
    (id) => !(phone && id === "shortcuts")
  ).map((id) => ({
    id,
    title: sectionTitle(id),
    description: SECTION_DESCRIPTIONS[id],
    icon: ICONS[id],
    content: <div className="flex flex-col gap-2xl">{content[id]}</div>,
  }));

  return (
    <BaseSettingsPage
      sections={sections}
      current={current}
      onPick={(id) => {
        setCurrent(id);
        settingsTelemetry.track("settings_section_picked", { section: id });
      }}
      onCurrentChange={setCurrent}
      onBack={() => onClose("back")}
      phone={phone}
      focus={focus}
      onEscape={modalOpen ? null : () => onClose("escape")}
    />
  );
};

/** The live page, behind a boundary that keeps a throwing setting from taking the app down */
const SettingsPage = (props: SettingsPageProps) => (
  <SettingsBoundary onClose={props.onClose}>
    <LiveSettingsPage {...props} />
  </SettingsBoundary>
);

export default SettingsPage;

/** Row buttons on a phone: share the row's width */
const PHONE_BUTTON = "flex-1";

interface ProjectProps {
  phone: boolean;
  /** A project was imported and opened: the page gets out of its way */
  onImported: () => void;
}

/** Export and import as two rows of the Project card */
const Project = ({ phone, onImported }: ProjectProps) => {
  const open = (dialog: typeof ImportGithub | typeof ImportFs) => async () => {
    if (isImported(await PgView.setModal(dialog))) onImported();
  };
  const size = phone ? "lg" : "sm";
  // Names what Export takes: the page shows no other sign of it (HOO-2691)
  const exportRow = useExportRowCopy();
  return (
    <>
      <BaseSettingRow
        name={exportRow.name}
        description={exportRow.description}
        descriptionTestId="settings-open-project"
        phone={phone}
        control={<ExportProject className={phone ? PHONE_BUTTON : undefined} />}
      />
      <BaseSettingRow
        name="Import"
        description="Open a project from GitHub or your computer."
        phone={phone}
        control={
          <div className="flex w-full justify-end gap-2xs">
            <AsyncButton
              variant="secondary"
              size={size}
              className={phone ? PHONE_BUTTON : undefined}
              aria-label="Import from GitHub"
              startIcon={<RiGithubLine aria-hidden />}
              onClick={open(ImportGithub)}
              onError={reportButtonFailure("open the GitHub import")}
            >
              GitHub
            </AsyncButton>
            <AsyncButton
              variant="secondary"
              size={size}
              className={phone ? PHONE_BUTTON : undefined}
              aria-label="Import from files"
              startIcon={<ImportIcon aria-hidden />}
              onClick={open(ImportFs)}
              onError={reportButtonFailure("open the file import")}
            >
              Files
            </AsyncButton>
          </div>
        }
      />
    </>
  );
};

/** The wallet's and the program's pages in the chosen explorer, when there are any */
const ExplorerLinks = ({ phone }: { phone: boolean }) => {
  const explorer = useBlockExplorer();
  const wallet = useWallet();
  useProgramInfo();
  const pk = PgProgramInfo.getPkStr();
  if (!wallet && !pk) return null;
  return (
    <BaseSettingRow
      name="Open in explorer"
      description="Your wallet and program in the block explorer."
      phone={phone}
      control={
        <div className="flex flex-wrap justify-end gap-md type-body-sm">
          {wallet && (
            <Link
              href={explorer.getAddressUrl(wallet.publicKey.toBase58())}
              target="_blank"
              rel="noopener noreferrer"
            >
              Wallet
            </Link>
          )}
          {pk && (
            <Link
              href={explorer.getAddressUrl(pk)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Program
            </Link>
          )}
          {pk && (
            <Link
              href={explorer.getIdlUrl(pk)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Program IDL
            </Link>
          )}
        </div>
      }
    />
  );
};
