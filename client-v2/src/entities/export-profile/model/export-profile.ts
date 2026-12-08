/** A conversion that made a zip: a framework's, or the TypeScript profile */
export type ConvertedProfile = Lowercase<FrameworkName> | "typescript";

/** How a zip was made: converted, or the project's files as they are */
export type ExportProfile = ConvertedProfile | "as-is";
