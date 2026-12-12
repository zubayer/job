/**
 * Organization logo resolution. Only logos published by the organization itself are
 * referenced: structured job/organization metadata, or icons declared by the official
 * website. No third-party logo services, no fabricated logos — the UI falls back to a
 * monogram.
 */
import { registrableDomain, hostOf } from "../core/url";
import type { ParsedPage } from "./parse";

export interface LogoChoice { url: string; source: string }

export interface LogoResolver {
  resolve(input: { structuredLogo: string | null; officialDomain: string | null; homepage: ParsedPage | null; homepageUrl: string | null }): LogoChoice | null;
}

export class OfficialLogoResolver implements LogoResolver {
  resolve({ structuredLogo, officialDomain, homepage, homepageUrl }: Parameters<LogoResolver["resolve"]>[0]): LogoChoice | null {
    const isHttps = (u: string) => { try { return new URL(u).protocol === "https:"; } catch { return false; } };
    if (structuredLogo && isHttps(structuredLogo)) return { url: structuredLogo, source: "Job posting structured data (hiringOrganization.logo)" };
    if (!homepage || !officialDomain) return null;
    const official = registrableDomain(officialDomain);
    const onOfficial = (u: string) => registrableDomain(hostOf(u)) === official;
    const ldLogo = homepage.ldOrganizations.find((o) => o.logo && isHttps(o.logo))?.logo;
    if (ldLogo) return { url: ldLogo, source: `Organization structured data on ${homepageUrl}` };
    const icon = [...homepage.icons]
      .filter((i) => isHttps(i.href) && onOfficial(i.href) && i.sizes >= 64)
      .sort((a, b) => b.sizes - a.sizes)[0];
    if (icon) return { url: icon.href, source: `Site icon declared by ${homepageUrl}` };
    return null;
  }
}
