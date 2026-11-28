// Types for electron-polar-license-package. See docs/api.md.

export interface PolarEnvironment {
  name: "production" | "sandbox" | string;
  apiBase: string;
  organizationId: string;
  benefitId: string;
  /** Optional: the trial License Keys benefit (free trial product). Empty or "PASTE-…" = trials off. */
  trialBenefitId?: string;
  reclaimUrl?: string;
}

/** Which kind of key this computer is activated with. */
export type LicenseKind = "paid" | "trial";

export interface LicenseStatus {
  licensed: boolean;
  configured: boolean;
  environment: string;
  label: string | null;
  displayKey: string | null;
  activatedAt: string | null;
  /** "paid" or "trial" while licensed (decided by the key's benefit); null otherwise. */
  kind: LicenseKind | null;
  /** When the key expires (ISO 8601). Trial keys have one; paid keys normally don't. */
  expiresAt: string | null;
  /** Trial only: whole days left, rounded up; 0 once the end date has passed. */
  trialDaysLeft: number | null;
  /** This computer's trial had ended when the app started (licensed is false). */
  trialEnded: boolean;
  thisComputer: string;
  /** The saved key was revoked/disabled (not an ended trial: see trialEnded). */
  deactivated: boolean;
  previousKey: string | null;
  previousActivatedAt: string | null;
}

export type LaunchState = "pending" | "notLicensed" | "confirmed" | "deactivated" | "offline";
export interface LaunchCheck { state: LaunchState; message: string; }

export type ErrorKind =
  | "notConfigured" | "emptyKey" | "notRecognized" | "wrongProduct" | "inUseElsewhere"
  | "deactivated" | "expired" | "network" | "storage" | "nothingToRelease" | "unexpected";

/** What activate() / release() reject with. `message` is customer-ready. */
export interface LicenseErrorShape { kind: ErrorKind; message: string; }

export declare class LicenseError extends Error {
  kind: ErrorKind;
  constructor(kind: ErrorKind, message: string);
  toJSON(): LicenseErrorShape;
}

export declare function production(organizationId: string, benefitId: string, extra?: Partial<PolarEnvironment>): PolarEnvironment;
export declare function sandbox(organizationId: string, benefitId: string, extra?: Partial<PolarEnvironment>): PolarEnvironment;
export declare function isConfigured(environment: PolarEnvironment): boolean;
/** The trial benefit ID, or null when trials are off. */
export declare function trialBenefitOf(environment: PolarEnvironment): string | null;

export interface SetupOptions {
  production: PolarEnvironment;
  sandbox: PolarEnvironment;
  useSandbox?: boolean;
  reclaimUrl?: string;
  supportContact?: string;
  onLicensed?: (status: LicenseStatus) => void | Promise<void>;
  licenseDir?: string;
  fileName?: string;
  allow?: (webContents: import("electron").WebContents) => boolean;
  registerPreload?: boolean;
  session?: import("electron").Session;
}

export interface PolarLicenseHandle {
  ready: Promise<LicenseStatus>;
  environment: PolarEnvironment;
  status(): LicenseStatus;
  isLicensed(): boolean;
  launchCheck(): LaunchCheck;
  activate(key: string): Promise<LicenseStatus>;
  release(): Promise<void>;
  readonly licensing: Licensing;
}

export declare function setupPolarLicense(options: SetupOptions): PolarLicenseHandle;
export declare function chooseEnvironment(o: { production: PolarEnvironment; sandbox: PolarEnvironment; useSandbox?: boolean; isPackaged: boolean; envFlag?: string }): PolarEnvironment;

export interface Licensing {
  status(): LicenseStatus;
  activate(key: string): Promise<LicenseStatus>;
  release(): Promise<void>;
  launchCheck(): Promise<LaunchCheck>;
  describe(state: LaunchState): string;
  readonly filePath: string;
  machineFingerprint(): string;
  readonly environment: PolarEnvironment;
}

export interface CreateLicensingOptions {
  environment: PolarEnvironment;
  dir: string;
  supportContact?: string;
  reclaimUrl?: string;
  debug?: boolean;
  fileName?: string;
  appName?: string;
  appVersion?: string;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  /** Tests only: () => ms since 1970, used as the launch time and "now". */
  clock?: () => number;
}
export declare function createLicensing(options: CreateLicensingOptions): Licensing;

export declare function machineFingerprint(override?: string): string;
export declare function machineLabel(): string;
export declare const ErrorKind: { readonly [K in ErrorKind]: K };
export declare const LaunchState: { readonly [K in LaunchState]: K };

/** In pages: provided by the package's preload. */
declare global {
  interface Window {
    polarLicense: {
      getStatus(): Promise<LicenseStatus>;
      activate(key: string): Promise<LicenseStatus>;
      release(): Promise<void>;
      getLaunchCheck(): Promise<LaunchCheck>;
      waitForLaunchCheck(timeoutMs?: number, intervalMs?: number): Promise<LaunchCheck>;
      quit(): Promise<void>;
    };
  }
}
