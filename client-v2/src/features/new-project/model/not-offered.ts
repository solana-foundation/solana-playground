/** Keeps the tuple's literal types while checking each is a framework's name */
const frameworkNames = <T extends readonly FrameworkName[]>(names: T) => names;

/** Frameworks a new project does not start from: Seahorse is deprecated upstream */
export const NOT_OFFERED = frameworkNames(["Seahorse"] as const);

export type NotOfferedFramework = typeof NOT_OFFERED[number];
