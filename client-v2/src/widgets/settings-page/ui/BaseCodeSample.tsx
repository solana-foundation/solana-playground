/** Two lines in the picked code font, with the glyphs fonts tell apart */
const BaseCodeSample = ({ font }: { font: string }) => (
  <pre
    aria-hidden
    style={{ fontFamily: font }}
    className="mx-lg mb-lg overflow-x-auto rounded-control bg-emphasized px-md py-sm type-mono-code whitespace-pre text-subtle"
  >
    {"pub fn initialize(ctx: Context<Init>) -> Result<()> {\n"}
    {"    let count = 0; // 0O 1lI {} []"}
  </pre>
);

export default BaseCodeSample;
