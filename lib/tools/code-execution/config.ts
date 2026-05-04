export const CODE_EXECUTION_LIMITS = {
  promptMaxChars: 8_000,
  codeMaxChars: 24_000,
  timeoutMs: 60_000,
  installTimeoutMs: 90_000,
  stdoutMaxBytes: 64 * 1024,
  stderrMaxBytes: 32 * 1024,
  maxOutputFiles: 8,
  maxOutputFileBytes: 5 * 1024 * 1024,
  maxTotalOutputBytes: 15 * 1024 * 1024,
  maxOnDemandPackages: 8,
  retentionDays: 14,
  retentionMaxFilesPerUser: 50,
  maxConcurrentPerUser: 2,
  maxRunsPerUserPerDay: 50,
} as const;

export const GENERATED_CODE_BLOB_PREFIX = "generated/code";

export const ALLOWED_OUTPUT_EXTENSIONS = new Set([
  // Documents
  ".csv",
  ".docx",
  ".epub",
  ".html",
  ".json",
  ".md",
  ".odt",
  ".pdf",
  ".pptx",
  ".rtf",
  ".svg",
  ".txt",
  ".xlsx",
  ".xml",
  // Images
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".png",
  ".tif",
  ".tiff",
  ".webp",
  // Audio
  ".m4a",
  ".mp3",
  ".ogg",
  ".wav",
  // Video
  ".mov",
  ".mp4",
  ".webm",
  // Archives
  ".7z",
  ".gz",
  ".tar",
  ".tgz",
  ".zip",
  // Calendar / misc
  ".ics",
]);

// Pre-installed in the Vercel Sandbox on every cold-start. Keep this list
// tight: each entry adds wheel download + import-time cost. The picks below
// cover the 80% case (data analysis + document creation) without dragging in
// the SciPy/sklearn stack.
//
// Versions are pinned to keep behaviour reproducible. Bump intentionally.
export const PREINSTALLED_PYTHON_PACKAGES: readonly {
  name: string;
  pin: string;
  reason: string;
}[] = [
  { name: "numpy", pin: "2.1.3", reason: "Numerical arrays" },
  { name: "pandas", pin: "2.2.3", reason: "Tabular data analysis" },
  {
    name: "matplotlib",
    pin: "3.9.2",
    reason: "Charts (Agg backend, no display)",
  },
  { name: "Pillow", pin: "11.0.0", reason: "Image read/write/manipulation" },
  { name: "python-docx", pin: "1.1.2", reason: "Microsoft Word documents" },
  { name: "openpyxl", pin: "3.1.5", reason: "Microsoft Excel workbooks" },
  { name: "reportlab", pin: "4.2.5", reason: "Rich PDFs with layouts" },
  { name: "pypdf", pin: "5.1.0", reason: "PDF reading and merging" },
  { name: "python-pptx", pin: "1.0.2", reason: "PowerPoint decks" },
  { name: "markdown", pin: "3.7", reason: "Markdown to HTML conversion" },
  { name: "beautifulsoup4", pin: "4.12.3", reason: "HTML/XML parsing" },
  { name: "lxml", pin: "5.3.0", reason: "Fast XML processing" },
];

// Curated allowlist of packages the model can request with `requirements`.
// We keep this explicit so a stray hallucinated package name (or worse, a
// typo-squat) cannot reach the index. Entries are normalised to PEP 503
// canonical form ("python-docx" not "python_docx").
//
// When adding entries:
//  - Verify the package is published on PyPI under the exact name listed.
//  - Prefer packages with prebuilt manylinux wheels (faster install).
//  - Avoid anything that requires native build tooling we don't ship.
export const INSTALLABLE_PYTHON_PACKAGES: readonly string[] = [
  // Data + science
  "scipy",
  "scikit-learn",
  "statsmodels",
  "sympy",
  "networkx",
  "polars",
  "pyarrow",
  "duckdb",
  "xlrd",
  // Plotting + viz
  "seaborn",
  "plotly",
  "kaleido",
  "altair",
  "bokeh",
  // Documents + parsing
  "weasyprint",
  "fpdf2",
  "pdfplumber",
  "tabula-py",
  "ezdxf",
  "html2text",
  "mammoth",
  "docx2pdf",
  "pikepdf",
  "img2pdf",
  // Text + nlp
  "nltk",
  "regex",
  "rapidfuzz",
  "unidecode",
  "ftfy",
  "langdetect",
  "tiktoken",
  // Data formats
  "pyyaml",
  "tomli",
  "tomli-w",
  "orjson",
  "ujson",
  "msgpack",
  "xmltodict",
  "jsonschema",
  // Time + dates
  "python-dateutil",
  "pytz",
  "pendulum",
  // Geo
  "geopy",
  "pyproj",
  "shapely",
  // Imaging extensions
  "imageio",
  "qrcode",
  "barcode",
  "python-barcode",
  // Misc utility
  "tqdm",
  "humanize",
  "more-itertools",
  "tabulate",
  "rich",
  "faker",
  "phonenumbers",
];

const PACKAGE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function canonicalise(name: string): string {
  return name.trim().toLowerCase().replace(/_/g, "-");
}

const ALLOWED_PACKAGE_SET = new Set<string>(
  [
    ...PREINSTALLED_PYTHON_PACKAGES.map((p) => canonicalise(p.name)),
    ...INSTALLABLE_PYTHON_PACKAGES.map(canonicalise),
  ].filter(Boolean)
);

export type PackageValidationResult =
  | { ok: true; canonical: string }
  | { ok: false; reason: string };

export function validatePackageName(raw: string): PackageValidationResult {
  if (!raw || typeof raw !== "string") {
    return { ok: false, reason: "Package name must be a non-empty string." };
  }
  const canonical = canonicalise(raw);
  if (!PACKAGE_NAME_PATTERN.test(canonical)) {
    return {
      ok: false,
      reason: `Package name "${raw}" is not in canonical PyPI form.`,
    };
  }
  if (!ALLOWED_PACKAGE_SET.has(canonical)) {
    return {
      ok: false,
      reason: `Package "${canonical}" is not in the install allowlist.`,
    };
  }
  return { ok: true, canonical };
}

export function listAllowedPackages(): string[] {
  return Array.from(ALLOWED_PACKAGE_SET).sort();
}
