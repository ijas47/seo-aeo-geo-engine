import { z } from "zod";

export const FounderSchema = z.object({
  name: z.string().min(1),
  role: z.string().min(1),
  socialUrls: z.array(z.string().url()).min(1),
});

export const ExactFactsSchema = z.object({
  pricing: z.array(z.string().min(1)).min(1),
  features: z.array(z.string().min(1)).min(1),
  locations: z.array(z.string().min(1)).min(1),
});

export const BrandSchema = z.object({
  name: z.string().min(1),
  canonicalUrl: z.string().url(),
  oneLineDescription: z.string().min(1),
  exactFacts: ExactFactsSchema,
  founders: z.array(FounderSchema).min(1),
});

export const GuardrailsSchema = z
  .object({
    autoPublish: z.boolean().default(false),
    requireQaBeforePublish: z.boolean().default(true),
    maxNewPagesPerDay: z.number().int().min(0).max(1),
    maxPageFixesPerDay: z.number().int().min(0).max(1),
    minPassageWords: z.number().int().min(1),
    maxPassageWords: z.number().int().min(1),
    maxReadingGrade: z.number().min(1).max(12).default(7),
  })
  .refine((guardrails) => guardrails.minPassageWords <= guardrails.maxPassageWords, {
    message: "minPassageWords must be less than or equal to maxPassageWords",
    path: ["minPassageWords"],
  });

export const FaqItemSchema = z.object({
  question: z.string().min(1),
  answer: z.string().min(1),
});

export const SiteConfigSchema = z.object({
  brand: BrandSchema,
  competitors: z.array(z.string().min(1)).min(1),
  trackedPrompts: z.array(z.string().min(8)).min(20).max(50),
  guardrails: GuardrailsSchema,
});

export type Founder = z.infer<typeof FounderSchema>;
export type ExactFacts = z.infer<typeof ExactFactsSchema>;
export type Brand = z.infer<typeof BrandSchema>;
export type Guardrails = z.infer<typeof GuardrailsSchema>;
export type FaqItem = z.infer<typeof FaqItemSchema>;
export type SiteConfig = z.infer<typeof SiteConfigSchema>;

export type JsonLdNode = Record<string, unknown>;

export function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0).length;
}

export function assertPassageWordCount(
  text: string,
  guardrails: Guardrails,
  label = "passage",
): number {
  const words = countWords(text);
  if (words < guardrails.minPassageWords || words > guardrails.maxPassageWords) {
    throw new Error(
      `${label} has ${words} words; guardrails require ${guardrails.minPassageWords}–${guardrails.maxPassageWords} words.`,
    );
  }
  return words;
}

export function canonicalOrigin(canonicalUrl: string): string {
  return canonicalUrl.replace(/\/$/, "");
}

export function organizationId(canonicalUrl: string): string {
  return `${canonicalOrigin(canonicalUrl)}/#organization`;
}

export function personId(canonicalUrl: string, name: string): string {
  return `${canonicalOrigin(canonicalUrl)}/#person-${slugify(name)}`;
}

export function uniqueUrls(urls: readonly string[]): string[] {
  return [...new Set(urls)];
}

export function brandSameAs(brand: Brand): string[] {
  return uniqueUrls(brand.founders.flatMap((founder) => founder.socialUrls));
}

export function findFounder(brand: Brand, name?: string): Founder {
  if (name === undefined) {
    const [first] = brand.founders;
    if (!first) {
      throw new Error("Brand has no founders.");
    }
    return first;
  }

  const match = brand.founders.find(
    (founder) => founder.name.toLowerCase() === name.toLowerCase(),
  );
  if (!match) {
    const available = brand.founders.map((founder) => founder.name).join(", ");
    throw new Error(`Founder "${name}" not found. Known founders: ${available}.`);
  }
  return match;
}

export function buildOrganizationJsonLd(brand: Brand): JsonLdNode {
  const origin = canonicalOrigin(brand.canonicalUrl);
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": organizationId(brand.canonicalUrl),
    name: brand.name,
    url: origin,
    description: brand.oneLineDescription,
    sameAs: brandSameAs(brand),
    knowsAbout: brand.exactFacts.features,
    areaServed: brand.exactFacts.locations.map((location) => ({
      "@type": "Place",
      name: location,
    })),
    makesOffer: brand.exactFacts.pricing.map((price) => ({
      "@type": "Offer",
      name: price,
    })),
    founder: brand.founders.map((founder) => personReference(brand, founder)),
    founders: brand.founders.map((founder) => personReference(brand, founder)),
  };
}

export function buildPersonJsonLd(founder: Founder, brand: Brand): JsonLdNode {
  return {
    "@context": "https://schema.org",
    "@type": "Person",
    "@id": personId(brand.canonicalUrl, founder.name),
    name: founder.name,
    jobTitle: founder.role,
    url: canonicalOrigin(brand.canonicalUrl),
    sameAs: uniqueUrls(founder.socialUrls),
    worksFor: {
      "@type": "Organization",
      "@id": organizationId(brand.canonicalUrl),
      name: brand.name,
      url: canonicalOrigin(brand.canonicalUrl),
    },
  };
}

export function buildArticleJsonLd(input: {
  brand: Brand;
  guardrails: Guardrails;
  headline: string;
  url: string;
  datePublished: string;
  description: string;
  passage: string;
  dateModified?: string;
  authorName?: string;
}): JsonLdNode {
  const passageWords = assertPassageWordCount(input.passage, input.guardrails, "article passage");
  const author = findFounder(input.brand, input.authorName);
  const node: JsonLdNode = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: input.headline,
    description: input.description,
    articleBody: input.passage,
    wordCount: passageWords,
    url: input.url,
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": input.url,
    },
    datePublished: input.datePublished,
    author: personReference(input.brand, author),
    publisher: {
      "@type": "Organization",
      "@id": organizationId(input.brand.canonicalUrl),
      name: input.brand.name,
      url: canonicalOrigin(input.brand.canonicalUrl),
    },
    about: {
      "@id": organizationId(input.brand.canonicalUrl),
    },
    mentions: input.brand.exactFacts.features.map((feature) => ({
      "@type": "Thing",
      name: feature,
    })),
  };

  if (input.dateModified !== undefined) {
    node.dateModified = input.dateModified;
  }

  return node;
}

export function buildFaqPageJsonLd(input: {
  brand: Brand;
  guardrails: Guardrails;
  items: readonly FaqItem[];
  url?: string;
}): JsonLdNode {
  if (input.items.length === 0) {
    throw new Error("FAQPage requires at least one question and answer.");
  }

  const parsed = input.items.map((item, index) => {
    const faq = FaqItemSchema.parse(item);
    assertPassageWordCount(faq.answer, input.guardrails, `FAQ answer ${index + 1}`);
    return faq;
  });

  const node: JsonLdNode = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    name: `${input.brand.name} FAQs`,
    isPartOf: {
      "@id": organizationId(input.brand.canonicalUrl),
    },
    mainEntity: parsed.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
        author: {
          "@id": organizationId(input.brand.canonicalUrl),
        },
      },
    })),
  };

  if (input.url !== undefined) {
    node.url = input.url;
    node.mainEntityOfPage = {
      "@type": "WebPage",
      "@id": input.url,
    };
  }

  return node;
}

export function buildEntityGraphJsonLd(brand: Brand): JsonLdNode {
  const organization = stripContext(buildOrganizationJsonLd(brand));
  const people = brand.founders.map((founder) => stripContext(buildPersonJsonLd(founder, brand)));

  return {
    "@context": "https://schema.org",
    "@graph": [organization, ...people],
  };
}

function personReference(brand: Brand, founder: Founder): JsonLdNode {
  return {
    "@type": "Person",
    "@id": personId(brand.canonicalUrl, founder.name),
    name: founder.name,
    jobTitle: founder.role,
    sameAs: uniqueUrls(founder.socialUrls),
  };
}

function stripContext(node: JsonLdNode): JsonLdNode {
  const { ["@context"]: _context, ...rest } = node;
  return rest;
}

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
