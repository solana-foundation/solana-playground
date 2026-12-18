import { createLogger } from "../../shared/lib/logger";
import { isRefusedWrite } from "../../shared/lib/storage-fallback";
import { PgCommon } from "../common";
import type { Disposable, KeyOf, SyncOrAsync } from "../types";
import { addInit, addOnDidChange, getChangePropName, PROPS } from "./common";

const log = createLogger("decorators:updatable");

/** Updatable decorator */
export type Updatable<T> = {
  /** Update state. */
  [PROPS.UPDATE]: (params: Partial<T>) => void;
  /** Refresh state (from storage if it exists). */
  [PROPS.REFRESH]: () => SyncOrAsync<void>;
};

/** Recursive `onDidChange${propertyName}` method types */
export type OnDidChangePropertyRecursive<T, U = FlattenObject<T>> = {
  [K in KeyOf<U> as `${typeof PROPS.ON_DID_CHANGE}${Capitalize<K>}`]: (
    cb: (value: U[K]) => void
  ) => Disposable;
};

/** Custom storage implementation */
type CustomStorage<T> = {
  /** Read from storage and deserialize the data. */
  read(): SyncOrAsync<T>;
  /** Serialize the data and write to storage. */
  write(state: T): SyncOrAsync<void>;
};

/**
 * Make a static class updatable.
 *
 * This decorator defines getters for the given prop names and adds an
 * `onDidChange${propertyName}` method for each prop.
 *
 * `update` method is responsible for both updating the state and dispatching
 * change events.
 *
 * NOTE: Types have to be added separately as decorators don't have proper
 * type support.
 */
export function updatable<T extends Record<string, any>>(params: {
  /** Default value to set */
  defaultState: Required<T>;
  /** Storage that is responsible with de/serialization */
  storage?: CustomStorage<T>;
  /** Whether to add proxy setters recursively */
  recursive?: boolean;
  /** Migrate data (runs before everything else in `init` and `refresh`) */
  migrate?: () => SyncOrAsync<Array<{ from: string; to: string }> | void>;
}) {
  return (sClass: any) => {
    // Add `onDidChange` methods
    addOnDidChange(sClass, params.defaultState, params.recursive);

    // Add `init` method
    addInit(sClass, async () => {
      // Set the internal state
      await sClass[PROPS.REFRESH]();

      // Define getters and setters
      for (const prop in params.defaultState) {
        if (!Object.hasOwn(sClass, prop)) {
          Object.defineProperty(sClass, prop, {
            get: () => sClass[PROPS.INTERNAL_STATE][prop],
            set: (value: T[keyof T]) => {
              sClass[PROPS.INTERNAL_STATE][prop] = value;
              sClass[PROPS.DISPATCH_CHANGE_EVENT](prop);
            },
          });
        }

        if (params.recursive) recursivelyDefineSetters(sClass, [prop]);
      }

      const { storage } = params;
      if (!storage) return;

      // Recursively get all accessors
      const getAllAccessors = (
        accessor: string[] = [],
        all: typeof accessor[] = []
      ) => {
        const value = PgCommon.getValue(params.defaultState, accessor);
        if (
          typeof value !== "object" ||
          value === null ||
          Array.isArray(value) ||
          PgCommon.isEqual(value, {})
        ) {
          all.push(accessor);
        } else if (!accessor.length || params.recursive) {
          for (const key in value) getAllAccessors([...accessor, key], all);
        }

        return all;
      };

      // Save to storage on change.
      //
      // This code used to be `sClass[PROPS.ON_DID_CHANGE]`, meaning we'd write
      // to storage even if non-updatable fields changed. This might sound
      // harmless at first, but it caused unexpected behavior elsewhere during
      // transition states.
      //
      // TODO: Separate internal state of decorators because this code stinks.
      return PgCommon.batchChanges(
        // NOTE: Creating a new callback is necessary here, otherwise `this`
        // keyword becomes unusable in `storage.write`.
        () => {
          // Don't save if it's not initialized
          if (!sClass[PROPS.IS_INITIALIZED]) return;

          // At the time of writing this comment, all decorators use the same
          // internal state, meaning `sClass[PROPS.INTERNAL_STATE]` may include
          // fields coming from other decorators such as `derivable`. This is
          // mainly because there are some methods such as `onDidChange` that
          // require the aggregated state value to be used. This also allows
          // using common functionality to implement the decorators. However, in
          // the future, especially if we decide to add more decorators that use
          // the same internal state, it might be worth creating a separate
          // internal state field for each. For now, it's sufficient to just
          // remove the fields that aren't defined in `params.defaultState` from
          // the internal state.
          //
          // NOTE: `removeExtraProperties` function cannot be used here because
          // we'd need to clone the internal state in order to not remove the
          // internal state fields, and `structuredClone` is not guaranteed to
          // work for all `derivable` fields.
          const updatableState = PgCommon.entries(
            sClass[PROPS.INTERNAL_STATE] as T & Record<string, unknown>
          ).reduce((acc, [prop, value]) => {
            if (params.defaultState[prop] !== undefined) acc[prop] = value;
            return acc;
          }, {} as T);

          // Do not save if it's the default state. This mitigates unintended
          // resets during and after a full app crash.
          if (updatableState === params.defaultState) return;

          // Runs in a timer, where a throw reaches no caller. A storage that
          // refuses the write, as a browser blocking site data does
          // (`shared/lib/storage-fallback`) or a full quota, keeps the change
          // for this page; anything else is a fault and is reported
          try {
            storage.write(updatableState);
          } catch (e) {
            if (isRefusedWrite(e)) {
              log.warn("state not saved: storage refused the write", {
                context: { e },
              });
            } else {
              log.error("state not saved", { context: { e }, report: true });
            }
          }
        },
        getAllAccessors()
          .map(getChangePropName)
          .map((prop) => sClass[prop])
      );
    });

    // Add `update` method
    (sClass as Updatable<T>)[PROPS.UPDATE] = (updates) => {
      for (const [prop, value] of Object.entries(updates)) {
        if (value !== undefined) sClass[prop] = value;
      }
    };

    // Add `refresh` method
    (sClass as Updatable<T>)[PROPS.REFRESH] = async () => {
      // Migrate if needed
      const migrations = await params.migrate?.();

      // Mutating `state` may have unintended side-effects, and we cannot use
      // `structuredClone` because some values, such as self-referencing object
      // and class instances, cannot be cloned properly.
      const state: T = params.storage
        ? await params.storage.read()
        : params.defaultState;

      if (migrations) {
        for (const migration of migrations) {
          // Get old value
          let value;
          try {
            value = PgCommon.getValue(state, migration.from);
            const fallback = PgCommon.getValue(
              params.defaultState,
              migration.to
            );
            if (!canMigrate(fallback, value)) continue;
          } catch {
            // The value has already been migrated
            continue;
          }

          // Set parents to empty objects if needed
          const to = PgCommon.normalizeAccessor(migration.to);
          for (const i in to) {
            PgCommon.getValue(state, to.slice(0, +i))[to[i]] ??= {};
          }

          // Set new value
          PgCommon.setValue(state, to, value);

          // The deletion of the old value will be handled in `removeExtraProperties`
        }
      }

      // Set the default if any prop is missing (recursively)
      const setMissingDefaults = (node: any, defaultState: any) => {
        if (Array.isArray(node)) return;

        for (const prop in defaultState) {
          if (node[prop] === undefined) {
            node[prop] = defaultState[prop];
          } else if (
            typeof node[prop] === "object" &&
            defaultState[prop] !== null
          ) {
            setMissingDefaults(node[prop], defaultState[prop]);
          }
        }
      };
      setMissingDefaults(state, params.defaultState);

      // Remove extra properties if a prop was removed (recursively)
      const removeExtraProperties = (node: any, defaultState: any) => {
        if (Array.isArray(node)) return;

        for (const prop in node) {
          if (defaultState[prop] === undefined) {
            delete node[prop];
          } else if (
            typeof node[prop] === "object" &&
            defaultState[prop] !== null
          ) {
            removeExtraProperties(node[prop], defaultState[prop]);
          }
        }
      };
      removeExtraProperties(state, params.defaultState);

      // Initialize or self-assign fields.
      //
      // If the field has already been initialized before, dispatch change
      // events by self-assigning the innermost values, which will also trigger
      // the change events of its parent fields (change events bubble up).
      //
      // NOTE: This part assumes change events always bubble up. If we ever
      // change it to bubble down (e.g. in `recursivelyDefineSetters`), we'd
      // need to update this part too.
      const handleFields = (
        classState: any,
        node: any,
        accessor: string[] = []
      ) => {
        for (const [prop, value] of Object.entries(node)) {
          if (params.recursive && typeof value === "object" && value !== null) {
            PgCommon.getValue(classState, accessor)[prop] ??= {};
            handleFields(classState, value, [...accessor, prop]);
          } else {
            PgCommon.setValue(classState, [...accessor, prop], value);
          }
        }
      };
      if (!sClass[PROPS.IS_INITIALIZED]) {
        handleFields(sClass[PROPS.INTERNAL_STATE], state);
      } else {
        handleFields(sClass, state);
      }
    };
  };
}

/**
 * Whether a stored value may move to a new id with this default. Anything else
 * is no value to carry over, so the new id keeps its own value or takes its
 * default: `setMissingDefaults` throws on a `null` and writes the characters of
 * a string default onto an object. A `null` default accepts any type.
 */
const canMigrate = (fallback: unknown, value: unknown) => {
  if (value === undefined || value === null) return false;
  return fallback === null || typeof value === typeof fallback;
};

/** Define proxy setters for properties recursively. */
const recursivelyDefineSetters = (sClass: any, accessor: string[]) => {
  const value = PgCommon.getValue(sClass, accessor);
  if (typeof value !== "object" || value === null) {
    // Self-assign to dispatch change events
    PgCommon.setValue(sClass, accessor, value);
    return;
  }

  const proxy = new Proxy(value, {
    set(target: any, prop: string, newValue: any) {
      target[prop] = newValue;

      // Setting a new value should dispatch a change event for all of the
      // parent objects. For example:
      //
      // ```
      // const obj = { nested: { number: 1 } };
      // obj.nested.number = 2;
      // ```
      //
      // Should trigger `onDidChangeNestedNumber`, `onDidChangeNested`, `onDidChange`.

      // 1. [nested].concat
      // 2. [nested, number].reduce
      // 3. [nested, nested.number].reverse
      // 4. [nested.number, nested].forEach
      accessor
        .concat([prop])
        .reduce((acc, cur, i) => {
          acc.push(accessor.slice(0, i).concat([cur]));
          return acc;
        }, [] as string[][])
        .reverse()
        .forEach(sClass[PROPS.DISPATCH_CHANGE_EVENT]);

      return true;
    },
  });
  PgCommon.setValue(sClass, accessor, proxy);

  for (const prop in proxy) {
    recursivelyDefineSetters(sClass, [...accessor, prop]);
  }
};

/**
 * Flatten the properties of the given object.
 *
 * ## Input:
 * ```ts
 * {
 *   isReady: boolean;
 *   nested: {
 *     id: number;
 *     double: {
 *       name: string;
 *     };
 *   };
 * }
 * ```
 *
 * ## Output:
 * ```ts
 * {
 *   isReady: boolean;
 *   nested: {
 *     id: number;
 *     double: {
 *       name: string;
 *     };
 *   }
 *   nestedId: number;
 *   nestedDouble: {
 *     name: string;
 *   }
 *   nestedDoubleName: string;
 * }
 * ```
 */
type FlattenObject<T, U = PropertiesToUnionOfTuples<T>> = MapNestedProperties<
  // This check solves `Type instantiation is excessively deep and possibly infinite.`
  U extends [string[], unknown] ? U : never
>;

/** Maps the given tuple to an object */
type MapNestedProperties<T extends [string[], unknown]> = {
  [K in T as Uncapitalize<JoinCapitalized<K[0]>>]: K[1];
};

/** Join the given string array capitalized */
type JoinCapitalized<T extends string[]> = T extends [
  // infer Head extends string,
  // ...infer Tail extends string[]
  infer Head,
  ...infer Tail
]
  ? Head extends string
    ? Tail extends string[]
      ? `${Capitalize<Head>}${JoinCapitalized<Tail>}`
      : never
    : never
  : "";

/** Map the property values to a union of tuples */
type PropertiesToUnionOfTuples<T, Acc extends string[] = []> = {
  [K in keyof T]: K extends KeyOf<T>
    ? T[K] extends object
      ? [[...Acc, K], T[K]] | PropertiesToUnionOfTuples<T[K], [...Acc, K]>
      : [[...Acc, K], T[K]]
    : never;
}[keyof T];

if (import.meta.vitest) {
  const { describe, it, expect, vi } = import.meta.vitest;

  describe("utils/decorators/updatable", () => {
    /** A settings-shaped class whose storage holds `stored`. */
    const settingsWith = (stored: Record<string, unknown>) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the decorator adds its methods at runtime, untyped
      const sClass: any = class {};
      updatable<{ blockExplorer: { name: string } }>({
        defaultState: { blockExplorer: { name: "Solana Explorer" } },
        storage: { read: () => stored as never, write: () => {} },
        recursive: true,
        migrate: () => [
          { from: "other.blockExplorer", to: "blockExplorer.name" },
        ],
      })(sClass);
      return sClass;
    };

    it("loads without throwing when the old id holds null", async () => {
      // eslint-disable-next-line unicorn/no-null -- the stored JSON under test holds null
      const sClass = settingsWith({ other: { blockExplorer: null } });

      await sClass[PROPS.REFRESH]();

      expect(sClass[PROPS.INTERNAL_STATE]).toEqual({
        blockExplorer: { name: "Solana Explorer" },
      });
    });

    it("keeps the value under the new id when the old id holds null", async () => {
      const sClass = settingsWith({
        // eslint-disable-next-line unicorn/no-null -- the stored JSON under test holds null
        other: { blockExplorer: null },
        blockExplorer: { name: "Solscan" },
      });

      await sClass[PROPS.REFRESH]();

      expect(sClass[PROPS.INTERNAL_STATE]).toEqual({
        blockExplorer: { name: "Solscan" },
      });
    });

    it("loads the default when the old id holds an object", async () => {
      const sClass = settingsWith({ other: { blockExplorer: {} } });

      await sClass[PROPS.REFRESH]();

      expect(sClass[PROPS.INTERNAL_STATE]).toEqual({
        blockExplorer: { name: "Solana Explorer" },
      });
    });

    it("migrates a stored value from its old id", async () => {
      const sClass = settingsWith({ other: { blockExplorer: "Solscan" } });

      await sClass[PROPS.REFRESH]();

      expect(sClass[PROPS.INTERNAL_STATE]).toEqual({
        blockExplorer: { name: "Solscan" },
      });
    });

    it("keeps a change where the storage refuses to save it", async () => {
      vi.useFakeTimers();
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the decorator adds its methods at runtime, untyped
        const sClass: any = class {};
        updatable<{ blockExplorer: { name: string } }>({
          defaultState: { blockExplorer: { name: "Solana Explorer" } },
          storage: {
            read: () => ({} as never),
            // Where the browser blocks site data (`shared/lib/storage-fallback`)
            write: () => {
              throw new DOMException("blocked", "SecurityError");
            },
          },
          recursive: true,
        })(sClass);
        await sClass[PROPS.INIT]();

        sClass[PROPS.UPDATE]({ blockExplorer: { name: "Solscan" } });

        expect(() => vi.runAllTimers()).not.toThrow();
        expect(sClass[PROPS.INTERNAL_STATE]).toEqual({
          blockExplorer: { name: "Solscan" },
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });
}
