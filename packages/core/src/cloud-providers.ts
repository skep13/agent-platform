import type { ProviderConfig, ProviderKind, ProviderStatus } from "@agent-platform/registry";
import type { DoctorCheck } from "./ops-doctor.js";

export type CloudKind = "bedrock" | "vertex" | "foundry";

export type CloudProvider = ProviderConfig & { kind: CloudKind };

interface Cloud {
  name: string;
  settings: string[];
  addressOf: (provider: Partial<ProviderConfig>, where: string) => string;
  signIn: string;
}

const SHARED_SETTINGS = ["id", "kind", "baseUrl", "include", "data", "price", "vision"];
const KEY_SETTINGS = ["apiKeyEnv", "apiKeyFile"];

const AWS_REGION = /^(?!cn-)[a-z]{2}(?:-gov)?-[a-z]{4,12}-\d{1,2}$/;
const VERTEX_REGION = /^(?:global|us|eu|[a-z]{2,20}-[a-z]{2,20}\d{1,2})$/;
const VERTEX_MULTI_REGIONS = ["us", "eu"];
const GOOGLE_PROJECT = /^(?:(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const FOUNDRY_RESOURCE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])$/;
const FOUNDRY_ADDRESS = /^https:\/\/([a-z0-9-]{2,64})\.(?:services\.ai|openai)\.azure\.com$/;
const AWS_PROFILE = /^[\w .@+/-]{1,128}$/;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function readName(value: unknown, pattern: RegExp, setting: string, example: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`${setting} must be ${example}`);
  return value;
}

function bedrockAddress(provider: Partial<ProviderConfig>, where: string): string {
  const region = readName(provider.region, AWS_REGION, `${where}.region`, "an AWS region such as us-east-1");
  return `https://bedrock-runtime.${region}.amazonaws.com`;
}

function vertexAddress(provider: Partial<ProviderConfig>, where: string): string {
  readName(provider.project, GOOGLE_PROJECT, `${where}.project`, "a Google Cloud project id such as my-project");
  const region = readName(provider.region, VERTEX_REGION, `${where}.region`, "a Vertex AI location such as global or europe-west4");
  if (region === "global") return "https://aiplatform.googleapis.com";
  return VERTEX_MULTI_REGIONS.includes(region) ? `https://aiplatform.${region}.rep.googleapis.com` : `https://${region}-aiplatform.googleapis.com`;
}

function foundryAddress(provider: Partial<ProviderConfig>, where: string): string {
  if (provider.baseUrl === undefined) {
    const resource = readName(provider.resource, FOUNDRY_RESOURCE, `${where}.resource`, "the name of a Foundry resource such as my-resource");
    return `https://${resource}.services.ai.azure.com`;
  }
  const address = typeof provider.baseUrl === "string" ? provider.baseUrl.replace(/\/+$/, "") : "";
  const resource = FOUNDRY_ADDRESS.exec(address)?.[1];
  if (!resource || !FOUNDRY_RESOURCE.test(resource)) {
    throw new Error(`${where}.baseUrl must be the address of a Foundry resource with nothing after it, such as https://my-resource.services.ai.azure.com, so that a key is not sent anywhere else`);
  }
  if (provider.resource !== undefined && provider.resource !== resource) throw new Error(`${where}.baseUrl is not the address of the resource it names; give one of the two`);
  return address;
}

const CLOUDS: Record<CloudKind, Cloud> = {
  bedrock: { name: "AWS Bedrock", settings: ["region", "profile", ...KEY_SETTINGS], addressOf: bedrockAddress, signIn: "your AWS sign-in" },
  vertex: { name: "Google Vertex AI", settings: ["region", "project"], addressOf: vertexAddress, signIn: "your Google Cloud sign-in" },
  foundry: { name: "Microsoft Foundry", settings: ["resource", ...KEY_SETTINGS], addressOf: foundryAddress, signIn: "your Microsoft Entra sign-in" },
};

export const isCloudKind = (kind: ProviderKind | undefined): kind is CloudKind => kind !== undefined && Object.hasOwn(CLOUDS, kind);

export function isCloudProvider<P extends { kind?: ProviderKind }>(provider: P): provider is P & { kind: CloudKind } {
  return isCloudKind(provider.kind);
}

function refuseUnknownSettings(provider: Partial<ProviderConfig>, cloud: Cloud, where: string): void {
  const known = [...SHARED_SETTINGS, ...cloud.settings];
  const unknown = Object.keys(provider).find((key) => !known.includes(key));
  if (unknown === undefined) return;
  throw new Error(`${where}.${unknown} is not a setting for ${cloud.name} (expected ${known.join(", ")}). Keys and sign-ins are never written here: they stay where the cloud's own tools keep them`);
}

function checkSignInNames(provider: Partial<ProviderConfig>, where: string): void {
  if (provider.apiKeyEnv !== undefined) readName(provider.apiKeyEnv, VARIABLE_NAME, `${where}.apiKeyEnv`, "the name of an environment variable, not the key itself");
  if (provider.apiKeyFile !== undefined && (typeof provider.apiKeyFile !== "string" || !provider.apiKeyFile.trim())) throw new Error(`${where}.apiKeyFile must be the path of a file`);
  if (provider.profile === undefined) return;
  readName(provider.profile, AWS_PROFILE, `${where}.profile`, "the name of a profile in your AWS configuration");
  if (provider.apiKeyEnv !== undefined || provider.apiKeyFile !== undefined) throw new Error(`${where} names both a profile and a key; give one of the two`);
}

function checkInclude(provider: Partial<ProviderConfig> & { kind: CloudKind }, where: string): void {
  const { include } = provider;
  if (include !== undefined && (!Array.isArray(include) || !include.every((name) => typeof name === "string" && name.trim()))) throw new Error(`${where}.include must be a list of model names`);
  if (provider.kind === "foundry" && !include?.length) throw new Error(`${where}.include must list the names of your deployments, since Foundry does not list them to a model client`);
}

export function normalizeCloudProvider(provider: Partial<ProviderConfig> & { kind: CloudKind }, where: string): { baseUrl: string } {
  const cloud = CLOUDS[provider.kind];
  refuseUnknownSettings(provider, cloud, where);
  checkSignInNames(provider, where);
  checkInclude(provider, where);
  const baseUrl = cloud.addressOf(provider, where);
  if (provider.baseUrl !== undefined && provider.baseUrl.replace(/\/+$/, "") !== baseUrl) {
    throw new Error(`${where}.baseUrl cannot be set for ${cloud.name}: the address comes from the region, so that a sign-in is not sent anywhere else. Leave it out`);
  }
  return { baseUrl };
}

export function checkCloudAddress(provider: CloudProvider): void {
  normalizeCloudProvider(provider, `provider ${provider.id}`);
}

function signInOf(provider: CloudProvider): string {
  if (provider.apiKeyEnv) return `the key in $${provider.apiKeyEnv}`;
  if (provider.apiKeyFile) return "the key in a file";
  return provider.profile ? `the AWS profile ${provider.profile}` : CLOUDS[provider.kind].signIn;
}

export function cloudRoute(provider: CloudProvider): string {
  const place = provider.region ?? provider.resource ?? new URL(provider.baseUrl).hostname.split(".")[0];
  return `${CLOUDS[provider.kind].name}, ${place}, with ${signInOf(provider)}`;
}

function signInResult(provider: CloudProvider, status: ProviderStatus | undefined): Pick<DoctorCheck, "ok" | "detail"> {
  if (!status?.online) return { ok: false, detail: status?.error ?? "not asked yet" };
  if (!provider.include?.length) return { ok: true, detail: `signed in, ${status.models} models` };
  if (provider.apiKeyEnv || provider.apiKeyFile) return { ok: null, detail: "key found, not tried yet; it and the models named in include are checked when they are first used" };
  if (provider.kind === "bedrock") return { ok: null, detail: "sign-in found, not tried yet; it and the models named in include are checked when they are first used" };
  return { ok: true, detail: "signed in; the models named in include are not checked until they are used" };
}

const UNUSED_AWS_ADDRESS_SETTINGS = ["AWS_USE_FIPS_ENDPOINT", "AWS_USE_DUALSTACK_ENDPOINT"];

function unusedSettingsNote(provider: CloudProvider): string {
  const unused = provider.kind === "bedrock" ? UNUSED_AWS_ADDRESS_SETTINGS.filter((name) => process.env[name]?.toLowerCase() === "true") : [];
  return unused.length ? `. ${unused.join(" and ")} changes nothing here: calls go to ${new URL(provider.baseUrl).hostname}` : "";
}

export function cloudDoctorChecks(providers: ProviderConfig[], statuses: ProviderStatus[]): DoctorCheck[] {
  return providers.filter(isCloudProvider).map((provider) => {
    const { ok, detail } = signInResult(provider, statuses.find((known) => known.id === provider.id));
    return { name: `Provider ${provider.id}`, ok, detail: `${cloudRoute(provider)}: ${detail}${unusedSettingsNote(provider)}` };
  });
}

export function keyFilesOf(providers: ProviderConfig[]): string[] {
  return providers.flatMap((provider) => (provider.apiKeyFile ? [provider.apiKeyFile] : []));
}
