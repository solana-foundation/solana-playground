import { CopyButton } from "@/shared/ds/copy-button";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
// TODO(B1): the DS `CodeBlock` (B1, the assistant thread) replaces the old
// kit's once it lands; until then the block keeps its old look
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/shared/ui/code-block";

interface CodeResultProps {
  children: string;
}

/** A fetched account or received events, as JSON the user can copy whole */
const CodeResult = ({ children }: CodeResultProps) => (
  <CodeBlock>
    <CodeBlockHeader>
      <CodeBlockTitle>JSON</CodeBlockTitle>
      <CodeBlockActions>
        <CopyButton
          value={children}
          onError={reportButtonFailure("copy the JSON")}
        />
      </CodeBlockActions>
    </CodeBlockHeader>
    <CodeBlockContent className="max-h-80 overflow-auto select-text">
      {children}
    </CodeBlockContent>
  </CodeBlock>
);

export default CodeResult;
