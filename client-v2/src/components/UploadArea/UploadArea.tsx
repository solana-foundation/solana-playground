import { RiCheckboxCircleFill, RiUploadLine } from "@remixicon/react";
import type { FC } from "react";
import type { DropzoneOptions, DropzoneState } from "react-dropzone";
import { useDropzone } from "react-dropzone";

import { cn } from "@/shared/lib/utils";

import { PgCommon } from "../../utils";

interface UploadAreaProps extends DropzoneOptions {
  /** Callback to run on drop or import */
  onDrop: (files: any) => Promise<void>;
  /** Error message to show */
  error: string;
  /** Default message to show */
  text?: string;
  /** The amount of files that are uploaded */
  filesLength?: number;
  className?: string;
}

/**
 * The drop target of the project import, on the design system's tokens (it
 * draws inside a design-system dialog): a
 * dashed area that takes files, or a Cargo workspace directory, dropped on
 * it or picked with a click. It stays a `react-dropzone` area rather than
 * `FileUpload.Dropzone`: the import reads the dropped directory's tree
 * through the dropzone's file reader.
 */
const UploadArea: FC<React.PropsWithChildren<UploadAreaProps>> = ({
  className,
  ...props
}) => {
  const { getRootProps, getInputProps, isDragActive } = useDropzone(props);

  return (
    <div
      {...getRootProps()}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-xs rounded-card border border-dashed border-default bg-emphasized p-3xl text-subtle transition-colors",
        "hover:border-default-hover hover:text-strong focus-visible:focus-ring",
        isDragActive && "border-default-selected bg-emphasized-hover",
        className
      )}
    >
      <input {...getInputProps()} />
      <RiUploadLine aria-hidden className="size-icon-lg" />
      <ImportResult isDragActive={isDragActive} {...props} />
    </div>
  );
};

type ImportResultProps = Pick<
  UploadAreaProps,
  "error" | "filesLength" | "text"
> &
  Pick<DropzoneState, "isDragActive"> &
  Pick<DropzoneOptions, "noClick">;

const ImportResult: FC<React.PropsWithChildren<ImportResultProps>> = ({
  error,
  text,
  filesLength,
  isDragActive,
  noClick,
}) => {
  if (error) {
    return (
      <div>
        <ImportResultText result="error">{error}</ImportResultText>
      </div>
    );
  }

  if (filesLength) {
    return (
      <div>
        <ImportResultText result="success">
          <RiCheckboxCircleFill aria-hidden className="size-icon-sm" />
          Imported {filesLength} {PgCommon.makePlural("file", filesLength)}.
        </ImportResultText>
      </div>
    );
  }

  if (isDragActive) return <ImportResultText>Drop here</ImportResultText>;

  return (
    <ImportResultText>
      {text ?? (noClick ? "Drop files" : "Select or drop files")}
    </ImportResultText>
  );
};

const RESULT_CLASSES = {
  error: "text-danger",
  success: "text-success",
};

const ImportResultText: FC<
  React.PropsWithChildren<{ result?: keyof typeof RESULT_CLASSES }>
> = ({ result, children }) => (
  <div
    className={cn(
      "flex items-center gap-xs type-body-sm-strong",
      result && RESULT_CLASSES[result]
    )}
  >
    {children}
  </div>
);

export default UploadArea;
