export type WorkbenchSettings = {
  language: string;
  country: string;
  platform: string;
  ratio: string;
  quality: string;
  visualStyle: string;
  taskStyle: string;
  density: string;
  batchSize: number;
  concurrency: number;
  delayRangeMs: [number, number];
  textModel: string;
  imageModel: string;
};

export type ProductInput = {
  title: string;
  sellingPoints: string;
  creativePrompt?: string;
  negativePrompt?: string;
  settings: WorkbenchSettings;
};

export type ProductAnalysis = {
  targetAudience: string[];
  coreSellingPoints: string[];
  visualDirection: string[];
  sceneSuggestions: string[];
  complianceNotes: string[];
  heroPrompt: string;
  negativePrompt: string;
  summary: string;
};

export type ImagePlan = {
  id: string;
  title: string;
  angle: string;
  composition: string;
  productPlacement: string;
  background: string;
  lighting: string;
  copywriting: string;
  prompt: string;
  negativePrompt: string;
};

export type ProjectRecord = {
  id: string;
  title: string;
  sellingPoints: string;
  referenceImagePath?: string | null;
  analysis?: ProductAnalysis | null;
  plans?: ImagePlan[] | null;
  settings: WorkbenchSettings;
  createdAt: string;
  updatedAt: string;
};

export type TaskStatus = "queued" | "running" | "succeeded" | "failed";

export type GenerationTask = {
  id: string;
  projectId: string;
  planId: string;
  status: TaskStatus;
  prompt: string;
  negativePrompt: string;
  outputPath?: string | null;
  error?: string | null;
  elapsedMs?: number | null;
  createdAt: string;
  updatedAt: string;
};

export type EventPayload = {
  type: "log" | "task" | "asset" | "settings";
  message: string;
  runId?: string;
  level?: "info" | "warning" | "error";
  phase?: string;
  task?: GenerationTask;
  asset?: AssetRecord;
  at: string;
};

export type WorkflowControl = {
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
};

export type ProviderType = "openai-compatible";

export type ProviderConfig = {
  providerType: ProviderType;
  baseURL: string;
  apiKey: string;
  textModel: string;
  imageModel: string;
};

export type PublicProviderConfig = Omit<ProviderConfig, "apiKey"> & {
  apiKeyConfigured: boolean;
  apiKeyMasked: string;
};

export type AssetRecord = {
  id: string;
  projectId: string;
  taskId: string;
  fileName: string;
  url: string;
  bytes: number;
  createdAt: string;
};

export type ApiStatus = {
  hasApiKey: boolean;
  mockMode: boolean;
  providerConfigured: boolean;
  providerType: ProviderType;
  baseURL: string;
  apiKeyConfigured: boolean;
  textModel: string;
  imageModel: string;
  storageDir: string;
};

export type AmazonProductInfo = {
  asin: string;
  productName: string;
  marketplace: string;
  targetPrice: string;
  productCost: string;
  category: string;
  lifecycleStage: string;
};

export type AmazonCompetitorInput = {
  asin: string;
  price: string;
  rating: string;
  reviewCount: string;
  url: string;
  notes: string;
};

export type AmazonListingInput = {
  title: string;
  bullets: string;
  description: string;
  aplus: string;
};

export type AmazonReviewInput = {
  sourceAsin: string;
  rating: string;
  text: string;
  date: string;
};

export type AmazonPpcSearchTermInput = {
  term: string;
  impressions: number;
  clicks: number;
  spend: number;
  orders: number;
  sales: number;
  acos?: number;
};

export type AmazonInventoryInput = {
  available: number;
  dailySales: number;
  inbound: number;
  leadTimeDays: number;
  purchaseCost: number;
};

export type AmazonAuditInput = {
  productInfo: AmazonProductInfo;
  competitors: AmazonCompetitorInput[];
  listingCurrent: AmazonListingInput;
  reviews: AmazonReviewInput[];
  ppcSearchTerms: AmazonPpcSearchTermInput[];
  inventory: AmazonInventoryInput;
};

export type AmazonReportRow = Record<string, string | number | boolean>;

export type AmazonAuditReport = {
  summary: {
    asin: string;
    productName: string;
    marketplace: string;
    missingInputs: string[];
    topFindings: string[];
    boundary: string;
  };
  competitor_audit: AmazonReportRow[];
  review_painpoints: AmazonReportRow[];
  keyword_map: AmazonReportRow[];
  listing_audit: AmazonReportRow[];
  image_aplus_brief: AmazonReportRow[];
  ppc_cleanup: AmazonReportRow[];
  inventory_risk: AmazonReportRow[];
  compliance_screening: AmazonReportRow[];
  action_plan: AmazonReportRow[];
};

export type AmazonListingCopyInput = {
  productInfo: AmazonProductInfo;
  listingCurrent?: Partial<AmazonListingInput>;
  brandName: string;
  productType: string;
  targetAudience: string;
  useCases: string;
  productFacts: string;
  material: string;
  dimensions: string;
  color: string;
  packageIncludes: string;
  compatibility: string;
  certifications: string;
  primaryKeywords: string[];
  secondaryKeywords: string[];
  backendKeywords: string[];
  forbiddenTerms: string[];
  competitorBrands: string[];
  complianceNotes: string;
};

export type AmazonListingDetail = {
  field: string;
  value: string;
  evidence: string;
};

export type AmazonKeywordPlacement = {
  keyword: string;
  placement: "title" | "bullet" | "description" | "backend" | "unused";
  reason: string;
  risk: "low" | "medium" | "high";
};

export type AmazonListingComplianceCheck = {
  severity: "pass" | "warning" | "block";
  field: string;
  issue: string;
  evidence: string;
  action: string;
  requiresHumanConfirmation: boolean;
};

export type AmazonListingCopyDraft = {
  title: string;
  bullets: string[];
  description: string;
  productDetails: AmazonListingDetail[];
  backendSearchTerms: string;
  aplusBrief: string[];
};

export type AmazonListingCopyResult = {
  mode: "api" | "rules";
  summary: string;
  draft: AmazonListingCopyDraft;
  keywordPlacements: AmazonKeywordPlacement[];
  complianceChecks: AmazonListingComplianceCheck[];
  blockedTerms: string[];
  humanReviewRequired: boolean;
  policyNotes: string[];
};

export type AmazonMonitorConfig = {
  marketplace: string;
  currency: string;
  marketplaceTimeZone: string;
  dailyRunTime: string;
  targetAcos: number;
  breakEvenAcos: number;
  grossMarginPercent: number;
  maxProductCostPercent: number;
  maxAdCostPercent: number;
  maxTotalCostPercent: number;
  minCtr: number;
  minConversionRate: number;
  autoBidEnabled: boolean;
  maxBidChangePercent: number;
  requireConsecutiveDays: number;
  minClicks: number;
  minSpend: number;
  minOrdersForBidIncrease: number;
  dataLagDays: number;
  maxSnapshotAgeHours: number;
  executionMode: "dry-run" | "live";
};

export type AmazonCollectionSource = "sample" | "manual" | "csv" | "ziniao-page";
export type AmazonStoreSource = AmazonCollectionSource | "unknown";

export type AmazonStoreRecord = {
  id: string;
  name: string;
  marketplace: string;
  currency: string;
  source: AmazonStoreSource;
  lastCollectedAt: string;
  archivedAt: string | null;
  updatedAt: string;
};

export type AmazonStoreContext = {
  stores: AmazonStoreRecord[];
  archivedStores: AmazonStoreRecord[];
  activeStoreId: string;
  selectionMode: "ziniao-session" | "selected" | "latest" | "none";
  lockedBySession: boolean;
  sessionStoreId: string;
};

export type AmazonListingSnapshot = {
  id: string;
  runId?: string | null;
  storeId: string;
  marketplace: string;
  asin: string;
  sku: string;
  title: string;
  bullets: string;
  description: string;
  aplusStatus: string;
  imageCount: number;
  price: number;
  status: string;
  buyBoxStatus: string;
  sellableStatus: string;
  rawJson: string;
  source: AmazonCollectionSource;
  screenshotPath?: string | null;
  collectedAt: string;
};

export type AmazonAdTargetSnapshot = {
  id: string;
  runId?: string | null;
  storeId: string;
  marketplace: string;
  asin: string;
  sku: string;
  campaignId: string;
  campaignName: string;
  adGroupName: string;
  targetId: string;
  targetText: string;
  matchType: string;
  state: string;
  suggestedBid: number;
  currentBid: number;
  impressions: number;
  clicks: number;
  ctr: number;
  spend: number;
  cpc: number;
  orders: number;
  sales: number;
  acos: number;
  roas: number;
  date: string;
  rawJson: string;
  source: AmazonCollectionSource;
  screenshotPath?: string | null;
  collectedAt: string;
};

export type AmazonInventorySnapshot = {
  id: string;
  runId?: string | null;
  storeId: string;
  marketplace: string;
  asin: string;
  sku: string;
  available: number;
  reserved: number;
  inbound: number;
  dailySales: number;
  leadTimeDays: number;
  purchaseCost: number;
  coverageDays: number;
  estimatedStockoutDate: string;
  cashTied: number;
  riskLevel: "P0" | "P1" | "P2" | "UNKNOWN";
  rawJson: string;
  source: AmazonCollectionSource;
  screenshotPath?: string | null;
  collectedAt: string;
};

export type AmazonBusinessReportSnapshot = {
  id: string;
  runId?: string | null;
  storeId: string;
  marketplace: string;
  asin: string;
  sku: string;
  date: string;
  sessions: number;
  pageViews: number;
  buyBoxPercent: number | null;
  unitsOrdered: number;
  unitSessionPercent: number | null;
  orderedProductSales: number;
  totalOrderItems: number;
  amazonFees: number;
  otherCosts: number;
  rawJson: string;
  source: AmazonCollectionSource;
  collectedAt: string;
};

export type AmazonRawArtifact = {
  id: string;
  runId: string;
  kind: "listing" | "ads" | "ads-campaign" | "ads-targeting" | "ads-search-term" | "business-report" | "inventory" | "screenshot" | "other";
  filePath: string;
  sha256: string;
  dataWindow: string;
  source: AmazonCollectionSource;
  createdAt: string;
};

export type AmazonSkuCost = {
  storeId: string;
  asin: string;
  sku: string;
  landedUnitCost: number;
  amazonFeePerUnit: number;
  otherCostPerUnit: number;
  updatedAt: string;
};

export type AmazonMetricPolicy = {
  storeId: string;
  asin: string;
  targetAcos?: number;
  maxProductCostPercent?: number;
  maxAdCostPercent?: number;
  maxTotalCostPercent?: number;
  minCtr?: number;
  minConversionRate?: number;
  maxBidChangePercent?: number;
  updatedAt: string;
};

export type AmazonRecommendationType = "listing" | "ads" | "inventory" | "compliance" | "keyword";
export type AmazonRecommendationStatus = "open" | "applied" | "rejected" | "skipped";

export type AmazonRecommendation = {
  id: string;
  storeId: string;
  type: AmazonRecommendationType;
  priority: "P0" | "P1" | "P2";
  asin: string;
  sku: string;
  targetId?: string;
  issue: string;
  evidence: string;
  recommendedAction: string;
  expectedImpact: string;
  riskLevel: string;
  allowAutoApply: boolean;
  requiresHumanConfirmation: boolean;
  originalValue?: number | null;
  recommendedValue?: number | null;
  ruleCode: string;
  status: AmazonRecommendationStatus;
  sourceSnapshotId?: string | null;
  createdAt: string;
};

export type AmazonAutomationAction = {
  id: string;
  recommendationId: string;
  storeId?: string;
  sourceSnapshotId?: string | null;
  executionMode?: "dry-run" | "live" | null;
  actionType: "bid-adjustment";
  status: "applied" | "failed" | "blocked" | "dry-run" | "verification_failed";
  originalValue: number;
  newValue: number;
  rule: string;
  beforeScreenshot?: string | null;
  afterScreenshot?: string | null;
  resultMessage: string;
  operator: string;
  createdAt: string;
  appliedAt?: string | null;
  runId?: string | null;
  verificationJson?: string | null;
};

export type AmazonActionImpactWindow = {
  startDate: string;
  endDate: string;
  days: number;
  impressions: number;
  clicks: number;
  orders: number;
  spend: number;
  sales: number;
  averageDailySpend: number;
  averageDailySales: number;
  averageDailyOrders: number;
  ctr: number;
  conversionRate: number;
  cpc: number | null;
  acos: number | null;
  roas: number | null;
};

export type AmazonActionImpactReview = {
  actionId: string;
  storeId: string;
  asin: string;
  sku: string;
  targetId: string;
  targetText: string;
  actionDate: string;
  direction: "increase" | "decrease";
  originalBid: number;
  newBid: number;
  status: "pending" | "improved" | "stable" | "degraded" | "confounded";
  confidence: "low" | "medium" | "high";
  preWindow: AmazonActionImpactWindow | null;
  postWindow: AmazonActionImpactWindow | null;
  deltas: {
    spendPerDayRate: number | null;
    salesPerDayRate: number | null;
    ordersPerDayRate: number | null;
    ctrPoints: number | null;
    conversionRatePoints: number | null;
    acosPoints: number | null;
  };
  evidence: string[];
  recommendation: string;
  requiresHumanConfirmation: true;
  autoRollbackAllowed: false;
};

export type AmazonActionImpactResult = {
  storeId: string;
  generatedAt: string;
  minimumPostDays: number;
  maximumWindowDays: number;
  summary: string;
  counts: { pending: number; improved: number; stable: number; degraded: number; confounded: number };
  reviews: AmazonActionImpactReview[];
  automationBoundary: string;
};

export type AmazonBidPagePreflight = {
  ready: boolean;
  message: string;
  pageUrl: string;
  pageTitle: string;
  matchedBy: "target-id" | "target-text" | "none";
  rowMatches: number;
  bidInputs: number;
  currentBid: number | null;
  submitControls: number;
};

export type AmazonActionPreview = {
  allowed: boolean;
  message: string;
  recommendation: AmazonRecommendation | null;
  originalValue: number;
  newValue: number;
  executionMode: "dry-run" | "live";
  pagePreflight?: AmazonBidPagePreflight | null;
};

export type AmazonCollectionReportKind =
  | "listing"
  | "ads-campaign"
  | "ads-targeting"
  | "ads-search-term"
  | "inventory"
  | "business-report";

export type AmazonCollectionCoverage = {
  coverageStatus: "unknown" | "complete" | "partial" | "empty";
  decisionReady: boolean;
  missingRequiredKinds: AmazonCollectionReportKind[];
  missingOperationalKinds: AmazonCollectionReportKind[];
};

export type AmazonMonitorRun = {
  id: string;
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string | null;
  summary: string;
  errors: string[];
  snapshotCounts: {
    listings: number;
    adTargets: number;
    inventory: number;
    businessReports?: number;
    searchTerms?: number;
    reviews?: number;
  };
  storeId?: string;
  marketplace?: string;
  source?: AmazonCollectionSource;
  reportKinds?: AmazonRawArtifact["kind"][];
  keywordAssetCount?: number;
  coverageStatus: AmazonCollectionCoverage["coverageStatus"];
  decisionReady: boolean;
  missingRequiredKinds: AmazonCollectionReportKind[];
  missingOperationalKinds: AmazonCollectionReportKind[];
};

export type AmazonKeywordAsset = {
  id: string;
  storeId?: string;
  runId?: string | null;
  asin: string;
  keyword: string;
  type: "high-converting" | "waste" | "negative-candidate" | "listing-core";
  source: string;
  evidence: string;
  createdAt: string;
};

export type AmazonSearchTermSnapshot = {
  id: string;
  runId: string;
  storeId: string;
  marketplace: string;
  asin: string;
  sku: string;
  campaignId: string;
  campaignName: string;
  adGroupName: string;
  targeting: string;
  matchType: string;
  searchTerm: string;
  startDate: string;
  endDate: string;
  impressions: number;
  clicks: number;
  spend: number;
  orders: number;
  sales: number;
  rawJson: string;
  source: AmazonCollectionSource;
  collectedAt: string;
};

export type AmazonReviewEvidenceKind = "review" | "qa-question" | "qa-answer";

export type AmazonReviewTheme =
  | "quality-durability"
  | "fit-size"
  | "assembly"
  | "comfort-usability"
  | "appearance"
  | "shipping-packaging"
  | "value-price"
  | "expectation-gap"
  | "other";

export type AmazonReviewSnapshot = {
  id: string;
  runId: string;
  storeId: string;
  marketplace: string;
  asin: string;
  sku: string;
  evidenceId: string;
  kind: AmazonReviewEvidenceKind;
  rating: number | null;
  title: string;
  text: string;
  date: string;
  verifiedPurchase: boolean | null;
  rawJson: string;
  source: AmazonCollectionSource;
  collectedAt: string;
};

export type AmazonReviewQuote = {
  evidenceId: string;
  kind: AmazonReviewEvidenceKind;
  rating: number | null;
  date: string;
  quote: string;
};

export type AmazonReviewInsightItem = {
  storeId: string;
  asin: string;
  sku: string;
  theme: AmazonReviewTheme;
  evidenceCount: number;
  reviewCount: number;
  negativeCount: number;
  positiveCount: number;
  questionCount: number;
  averageRating: number | null;
  latestEvidenceDate: string;
  confidence: "high" | "medium" | "low";
  summary: string;
  quotes: AmazonReviewQuote[];
  requiresHumanConfirmation: true;
  autoApplyAllowed: false;
};

export type AmazonReviewInsightsResult = {
  storeId: string;
  marketplace: string;
  runId: string | null;
  generatedAt: string;
  windowDays: 30 | 90 | 180;
  dataWindow: string;
  source: AmazonCollectionSource | "mixed" | "unknown";
  dataCompleteness: "complete" | "partial" | "missing";
  totalEvidence: number;
  undatedEvidence: number;
  asinCount: number;
  summary: string;
  counts: Record<AmazonReviewTheme, number>;
  items: AmazonReviewInsightItem[];
  missingEvidence: string[];
  automationBoundary: string;
};

export type AmazonReviewImportInput = {
  storeId: string;
  marketplace?: string;
  csv: string;
};

export type AmazonReviewImportResult = {
  imported: number;
  runId: string;
  insights: AmazonReviewInsightsResult;
};

export type AmazonKeywordOpportunityKind = "harvest" | "high-acos" | "conversion-gap" | "waste" | "low-relevance" | "observe";

export type AmazonKeywordOpportunity = {
  storeId: string;
  asin: string;
  sku: string;
  searchTerm: string;
  kind: AmazonKeywordOpportunityKind;
  priority: "P0" | "P1" | "P2";
  confidence: "high" | "medium" | "low";
  impressions: number;
  clicks: number;
  ctr: number | null;
  spend: number;
  cpc: number | null;
  orders: number;
  sales: number;
  conversionRate: number | null;
  acos: number | null;
  roas: number | null;
  campaignCount: number;
  targetingCount: number;
  rowCount: number;
  thresholds: {
    targetAcos: number;
    breakEvenAcos: number;
    minCtr: number;
    minConversionRate: number;
    minClicks: number;
    minSpend: number;
    minOrders: number;
  };
  evidence: string;
  recommendedAction: string;
  requiresHumanConfirmation: true;
  autoApplyAllowed: false;
};

export type AmazonKeywordOpportunityResult = {
  storeId: string;
  marketplace: string;
  runId: string | null;
  generatedAt: string;
  dataWindow: string;
  reportWindowStatus: "exact" | "mixed" | "undated" | "missing";
  source: AmazonCollectionSource | "mixed" | "unknown";
  dataCompleteness: "complete" | "partial" | "missing";
  totalRows: number;
  analyzedRows: number;
  excludedRows: number;
  summary: string;
  counts: Record<AmazonKeywordOpportunityKind, number>;
  items: AmazonKeywordOpportunity[];
  automationBoundary: string;
};

export type AmazonCollectInput = {
  source?: AmazonCollectionSource;
  assistedAdsExport?: boolean;
  storeId?: string;
  storeName?: string;
  marketplace?: string;
  currency?: string;
  debuggingPort?: number;
  seedHistory?: boolean;
  listings?: Partial<AmazonListingSnapshot>[];
  adTargets?: Partial<AmazonAdTargetSnapshot>[];
  inventory?: Partial<AmazonInventorySnapshot>[];
  businessReports?: Partial<AmazonBusinessReportSnapshot>[];
  listingCsv?: string;
  adCsv?: string;
  campaignCsv?: string;
  targetingCsv?: string;
  searchTermCsv?: string;
  reviewCsv?: string;
  inventoryCsv?: string;
  businessReportCsv?: string;
};

export type AmazonCollectResult = {
  run: AmazonMonitorRun;
  listings: AmazonListingSnapshot[];
  adTargets: AmazonAdTargetSnapshot[];
  inventory: AmazonInventorySnapshot[];
  businessReports: AmazonBusinessReportSnapshot[];
  keywordAssets: AmazonKeywordAsset[];
  searchTerms: AmazonSearchTermSnapshot[];
  reviews: AmazonReviewSnapshot[];
  reportKinds: AmazonRawArtifact["kind"][];
  mode: AmazonCollectionSource;
  message: string;
};

export type AmazonMonitorAnalysisResult = {
  mode: "api" | "rules";
  summary: string;
  recommendations: AmazonRecommendation[];
  keywordAssets: AmazonKeywordAsset[];
};

export type AmazonAdOptimizationCategory = "bid" | "keyword" | "budget" | "conversion" | "listing";

export type AmazonAdOptimizationItem = {
  priority: "P0" | "P1" | "P2";
  category: AmazonAdOptimizationCategory;
  asin: string;
  sku: string;
  targetId?: string;
  targetText?: string;
  issue: string;
  evidence: string;
  adjustment: string;
  expectedImpact: string;
  risk: string;
  autoEligible: boolean;
  requiresHumanConfirmation: boolean;
  originalBid?: number | null;
  suggestedBid?: number | null;
};

export type AmazonAdPrecisionMetric = {
  asin: string;
  sku: string;
  targetId: string;
  targetText: string;
  matchType: string;
  state: string;
  currentBid: number;
  suggestedBid: number;
  impressions: number;
  clicks: number;
  ctr: number;
  spend: number;
  cpc: number;
  orders: number;
  sales: number;
  totalSales: number;
  salesShareRate: number;
  conversionRate: number;
  listingConversionRate: number | null;
  acos: number | null;
  tacos: number | null;
  roas: number;
  productCost: number;
  productCostRate: number | null;
  adCostRate: number | null;
  totalCostRate: number | null;
  estimatedProfit: number;
  estimatedProfitRate: number | null;
  amazonFees: number;
  otherCosts: number;
  dataCompleteness: "complete" | "partial" | "missing";
  safeBidCeiling: number | null;
  status: "ok" | "warning" | "over-limit";
  violations: string[];
};

export type AmazonAdOptimizationReport = {
  mode: "api" | "rules";
  summary: string;
  dataWindow: string;
  precisionMetrics: AmazonAdPrecisionMetric[];
  bidAdjustments: AmazonAdOptimizationItem[];
  keywordActions: AmazonAdOptimizationItem[];
  conversionActions: AmazonAdOptimizationItem[];
  budgetGuidance: AmazonAdOptimizationItem[];
  sevenDayPlan: string[];
  guardrails: string[];
  missingData: string[];
};

export type AmazonSnapshotsResult = {
  config: AmazonMonitorConfig;
  listings: AmazonListingSnapshot[];
  adTargets: AmazonAdTargetSnapshot[];
  inventory: AmazonInventorySnapshot[];
  businessReports: AmazonBusinessReportSnapshot[];
  runs: AmazonMonitorRun[];
  actions: AmazonAutomationAction[];
  keywordAssets?: AmazonKeywordAsset[];
  reviews?: AmazonReviewSnapshot[];
};

export type AmazonMetricsSummary = {
  storeId: string;
  marketplace: string;
  windowDays: 7 | 14 | 30;
  windowStartDate: string;
  windowEndDate: string;
  attributionLagDays: number;
  dataWindow: string;
  totalSales: number;
  adSales: number;
  adSpend: number;
  impressions: number;
  clicks: number;
  adOrders: number;
  sessions: number;
  unitsOrdered: number;
  cpc: number | null;
  productCost: number;
  amazonFees: number;
  otherCosts: number;
  totalCost: number;
  estimatedProfit: number;
  ctr: number;
  adConversionRate: number;
  listingConversionRate: number | null;
  acos: number | null;
  tacos: number | null;
  roas: number | null;
  productCostRate: number | null;
  totalCostRate: number | null;
  estimatedProfitRate: number | null;
  dataCompleteness: "complete" | "partial" | "missing";
  missingData: string[];
  thresholdViolations: string[];
};

export type AmazonDataQualityCapabilityStatus = "ready" | "limited" | "blocked";

export type AmazonDataQualityCapability = {
  status: AmazonDataQualityCapabilityStatus;
  reasons: string[];
};

export type AmazonDataQualityCheck = {
  id: string;
  label: string;
  status: "ready" | "warning" | "blocked";
  message: string;
};

export type AmazonDataQualityGate = {
  storeId: string;
  evaluatedAt: string;
  dataWindow: string;
  overall: "ready" | "warning" | "blocked";
  summary: string;
  checks: AmazonDataQualityCheck[];
  capabilities: {
    diagnosis: AmazonDataQualityCapability;
    whatIf: AmazonDataQualityCapability;
    dailyReport: AmazonDataQualityCapability;
    liveBid: AmazonDataQualityCapability;
  };
};

export type AmazonInventoryForecastItem = {
  storeId: string;
  marketplace: string;
  asin: string;
  sku: string;
  windowDays: 7 | 14 | 30;
  dataWindow: string;
  sourceInventorySnapshotId: string | null;
  sourceRunId: string | null;
  available: number | null;
  reserved: number | null;
  inbound: number | null;
  leadTimeDays: number | null;
  reportedDailySales: number | null;
  observedDailyDemand: number | null;
  recent7DailyDemand: number | null;
  forecastDailyDemand: number | null;
  observedDays: number;
  recentObservedDays: number;
  velocityTrendPercent: number | null;
  availableCoverageDays: number | null;
  totalCoverageDays: number | null;
  projectedStockoutDate: string | null;
  recommendedOrderDate: string | null;
  recommendedReorderQuantity: number | null;
  targetCoverageDays: number | null;
  riskLevel: "P0" | "P1" | "P2" | "UNKNOWN";
  confidence: "high" | "medium" | "low";
  missingData: string[];
  evidence: string[];
  requiresHumanConfirmation: true;
};

export type AmazonInventoryForecastResult = {
  storeId: string;
  marketplace: string;
  generatedAt: string;
  windowDays: 7 | 14 | 30;
  windowStartDate: string;
  windowEndDate: string;
  dataWindow: string;
  safetyStockDays: number;
  summary: string;
  riskCounts: { P0: number; P1: number; P2: number; UNKNOWN: number };
  items: AmazonInventoryForecastItem[];
  automationBoundary: string;
};

export type AmazonAsinDiagnosticSignal = {
  code: string;
  category: "data" | "traffic" | "ads" | "conversion" | "listing" | "buy-box" | "inventory" | "cost";
  priority: "P0" | "P1" | "P2";
  issue: string;
  evidence: string;
  recommendedAction: string;
  requiresHumanConfirmation: true;
};

export type AmazonAsinDiagnostic = {
  storeId: string;
  asin: string;
  sku: string;
  windowDays: 7 | 14 | 30;
  dataWindow: string;
  sessions: number;
  unitsOrdered: number;
  totalSales: number;
  listingConversionRate: number | null;
  adImpressions: number;
  adClicks: number;
  adOrders: number;
  adSpend: number;
  adSales: number;
  ctr: number | null;
  adConversionRate: number | null;
  cpc: number | null;
  acos: number | null;
  tacos: number | null;
  roas: number | null;
  productCostRate: number | null;
  totalCostRate: number | null;
  estimatedProfitRate: number | null;
  listingStatus: string;
  buyBoxStatus: string;
  imageCount: number | null;
  aplusStatus: string;
  inventoryCoverageDays: number | null;
  inventoryRiskLevel: AmazonInventorySnapshot["riskLevel"] | "MISSING";
  dataCompleteness: "complete" | "partial" | "missing";
  missingData: string[];
  thresholds: {
    targetAcos: number;
    maxProductCostPercent: number;
    maxAdCostPercent: number;
    maxTotalCostPercent: number;
    minCtr: number;
    minConversionRate: number;
  };
  status: "healthy" | "warning" | "critical" | "insufficient-data";
  signals: AmazonAsinDiagnosticSignal[];
};

export type AmazonAsinDiagnosticsResult = {
  storeId: string;
  generatedAt: string;
  windowDays: 7 | 14 | 30;
  dataWindow: string;
  summary: string;
  diagnostics: AmazonAsinDiagnostic[];
  signalCounts: { P0: number; P1: number; P2: number };
  automationBoundary: string;
};

export type AmazonConversionRootCauseKind =
  | "data-gap"
  | "availability-blocker"
  | "traffic-relevance"
  | "click-through-gap"
  | "listing-conversion-gap"
  | "profit-pressure"
  | "scale-ready"
  | "observe";

export type AmazonConversionReviewEvidenceStatus = "not-collected" | "no-match" | "available" | "corroborated";

export type AmazonConversionReviewEvidence = {
  status: AmazonConversionReviewEvidenceStatus;
  dataWindow: string;
  theme: AmazonReviewTheme | null;
  evidenceCount: number;
  negativeCount: number;
  confidence: "high" | "medium" | "low";
  summary: string;
  quotes: AmazonReviewQuote[];
};

export type AmazonConversionRootCauseItem = {
  storeId: string;
  asin: string;
  sku: string;
  source: "search-term" | "asin-diagnostic";
  searchTerm: string | null;
  keywordKind: AmazonKeywordOpportunityKind | null;
  kind: AmazonConversionRootCauseKind;
  funnelStage: "data" | "availability" | "traffic" | "click" | "conversion" | "profit" | "scale" | "observe";
  priority: "P0" | "P1" | "P2";
  confidence: "high" | "medium" | "low";
  dataCompleteness: "complete" | "partial" | "missing";
  reviewEvidenceStatus: AmazonConversionReviewEvidenceStatus;
  reviewEvidence: AmazonConversionReviewEvidence;
  issue: string;
  evidence: string[];
  recommendedActions: string[];
  blockedActions: string[];
  metrics: {
    ctr: number | null;
    adConversionRate: number | null;
    listingConversionRate: number | null;
    acos: number | null;
    tacos: number | null;
    spend: number;
    sales: number;
    sessions: number;
    inventoryCoverageDays: number | null;
  };
  requiresHumanConfirmation: true;
  autoApplyAllowed: false;
};

export type AmazonConversionRootCauseResult = {
  storeId: string;
  generatedAt: string;
  dataWindow: string;
  windowAlignment: "aligned" | "mixed" | "missing";
  dataCompleteness: "complete" | "partial" | "missing";
  summary: string;
  counts: Record<AmazonConversionRootCauseKind, number>;
  items: AmazonConversionRootCauseItem[];
  missingEvidence: string[];
  automationBoundary: string;
};

export type AmazonTrendStatus = "improving" | "stable" | "declining" | "insufficient-data";

export type AmazonTrendMetric = {
  key: "totalSales" | "adSales" | "adSpend" | "adOrders" | "ctr" | "adConversionRate" | "listingConversionRate" | "acos" | "tacos" | "roas" | "estimatedProfitRate";
  label: string;
  format: "currency" | "number" | "percent" | "ratio";
  previous: number | null;
  current: number | null;
  absoluteDelta: number | null;
  changeRate: number | null;
  direction: "up" | "down" | "flat" | "unknown";
  impact: "positive" | "negative" | "neutral" | "unknown";
};

export type AmazonTrendSignal = {
  id: string;
  windowDays: 7 | 14 | 30;
  priority: "P0" | "P1" | "P2";
  code: string;
  issue: string;
  evidence: string;
  recommendedAction: string;
  requiresHumanConfirmation: true;
};

export type AmazonTrendWindow = {
  windowDays: 7 | 14 | 30;
  currentWindow: string;
  previousWindow: string;
  status: AmazonTrendStatus;
  dataCompleteness: "complete" | "partial" | "missing";
  metrics: AmazonTrendMetric[];
  signals: AmazonTrendSignal[];
  missingData: string[];
};

export type AmazonTrendAnalysis = {
  storeId: string;
  generatedAt: string;
  status: AmazonTrendStatus;
  summary: string;
  windows: AmazonTrendWindow[];
  signals: AmazonTrendSignal[];
  automationBoundary: string;
};

export type AmazonWhatIfInput = {
  storeId?: string;
  windowDays?: 7 | 14 | 30;
  trafficDeltaPercent: number;
  ctrDeltaPercent: number;
  conversionDeltaPercent: number;
  cpcDeltaPercent: number;
};

export type AmazonWhatIfMetrics = {
  impressions: number;
  clicks: number;
  orders: number;
  adSales: number;
  totalSales: number;
  adSpend: number;
  ctr: number;
  conversionRate: number;
  cpc: number | null;
  acos: number | null;
  tacos: number | null;
  roas: number | null;
  totalCostRate: number | null;
  estimatedProfitRate: number | null;
};

export type AmazonWhatIfResult = {
  storeId: string;
  dataWindow: string;
  input: AmazonWhatIfInput;
  baseline: AmazonWhatIfMetrics;
  scenario: AmazonWhatIfMetrics;
  delta: {
    orders: number;
    adSales: number;
    totalSales: number;
    adSpend: number;
  };
  status: "within-threshold" | "over-limit" | "cost-incomplete" | "insufficient-data";
  violations: string[];
  assumptions: string[];
};

export type AmazonReadinessStatus = "ready" | "warning" | "blocked";

export type AmazonReadinessCheck = {
  id: string;
  phase: "connection" | "data" | "diagnosis" | "decision" | "execution" | "delivery";
  label: string;
  status: AmazonReadinessStatus;
  message: string;
  action: string;
};

export type AmazonReadinessProfile = {
  id: "ai-diagnosis" | "real-collection" | "live-bid" | "daily-report";
  label: string;
  status: AmazonReadinessStatus;
  message: string;
};

export type AmazonWorkflowReadiness = {
  overall: AmazonReadinessStatus;
  checkedAt: string;
  deepChecked: boolean;
  profiles: AmazonReadinessProfile[];
  checks: AmazonReadinessCheck[];
  dataQuality: AmazonDataQualityGate;
  blockerCount: number;
  warningCount: number;
};

export type FeishuConfig = {
  webhookUrl: string;
  signSecret: string;
  dailyReportEnabled: boolean;
  sendTime: string;
};

export type PublicFeishuConfig = {
  webhookConfigured: boolean;
  webhookMasked: string;
  signSecretConfigured: boolean;
  signSecretMasked: string;
  dailyReportEnabled: boolean;
  sendTime: string;
};

export type FeishuConfigInput = {
  webhookUrl?: string;
  signSecret?: string;
  dailyReportEnabled?: boolean;
  sendTime?: string;
};

export type FeishuSendResult = {
  ok: boolean;
  status: "sent" | "not_configured" | "send_failed";
  message: string;
  response?: unknown;
  sentAt?: string | null;
};

export type AmazonDailyReportMetrics = {
  totalSales: number;
  totalAdSales: number;
  totalAdSpend: number;
  totalOrders: number;
  totalClicks: number;
  totalImpressions: number;
  ctr: number;
  conversionRate: number;
  adConversionRate: number;
  listingConversionRate: number | null;
  cpc: number;
  acos: number | null;
  tacos: number | null;
  roas: number;
  productCost: number;
  productCostRate: number | null;
  adCostRate: number | null;
  totalCostRate: number | null;
  estimatedProfit: number;
  estimatedProfitRate: number | null;
  amazonFees: number;
  otherCosts: number;
  dataCompleteness: "complete" | "partial" | "missing";
  missingData: string[];
};

export type AmazonDailyReport = {
  id: string;
  reportDate: string;
  storeId: string;
  marketplace: string;
  source: string;
  dataWindow: string;
  analysisMode: "api" | "rules";
  optimizationMode: "api" | "rules";
  collectionCoverage: AmazonCollectionCoverage;
  dataQuality: AmazonDataQualityGate;
  keywordOpportunities: AmazonKeywordOpportunityResult;
  conversionRootCauses: AmazonConversionRootCauseResult;
  reviewInsights: AmazonReviewInsightsResult;
  metrics: AmazonDailyReportMetrics;
  thresholdViolations: string[];
  listingAlerts: AmazonRecommendation[];
  inventoryAlerts: AmazonRecommendation[];
  adAlerts: AmazonRecommendation[];
  actionPlan: AmazonRecommendation[];
  automationAudit: AmazonAutomationAction[];
  actionImpact: AmazonActionImpactResult;
  markdown: string;
  feishuStatus: "pending" | "sent" | "send_failed" | "not_configured" | "disabled";
  feishuMessage: string;
  createdAt: string;
  sentAt?: string | null;
};

export type AmazonDailyReportRunInput = {
  collect?: boolean;
  sendFeishu?: boolean;
  automatic?: boolean;
  storeId?: string;
  collectInput?: AmazonCollectInput;
};

export type ZiniaoConfig = {
  clientPath: string;
  driverPath: string;
  socketPort: number;
  listenHost: string;
  company: string;
  username: string;
  password: string;
  requestTimeoutMs: number;
};

export type PublicZiniaoConfig = Omit<ZiniaoConfig, "password"> & {
  passwordConfigured: boolean;
  passwordMasked: string;
};

export type ZiniaoBrowserRecord = {
  browserOauth?: string;
  browserId?: string;
  browserName?: string;
  browserIp?: string;
  siteId?: string | number;
  isExpired?: boolean;
  platform_id?: string;
  platform_name?: string;
};

export type ZiniaoActionName =
  | "updateCore"
  | "applyAuth"
  | "getBrowserList"
  | "startBrowser"
  | "stopBrowser"
  | "logout"
  | "exit"
  | "ClearCache"
  | "ClearOnline"
  | "getPluginInstalled"
  | "getRunningInfo";

export type ZiniaoActionResponse = {
  ok: boolean;
  action: ZiniaoActionName | "ping" | "startClient";
  requestId: string;
  reachable?: boolean;
  statusCode?: number | string;
  err?: string;
  msg?: string;
  debuggingPort?: number;
  coreVersion?: string;
  coreType?: string;
  browserPath?: string;
  browserOauth?: string;
  browserId?: string;
  launcherPage?: string;
  downloadPath?: string;
  ipDetectionPage?: string;
  browserList?: ZiniaoBrowserRecord[];
  raw?: unknown;
};

export type ZiniaoSessionStatus = "idle" | "connecting" | "amazon_login_required" | "ready" | "collecting" | "executing" | "failed" | "closing";

export type ZiniaoSession = {
  id: string;
  status: ZiniaoSessionStatus;
  readOnlyMode: boolean;
  browserId: string;
  browserOauth: string;
  browserName: string;
  marketplace: string;
  debuggingPort?: number;
  coreType?: string;
  coreVersion?: string;
  browserPath?: string;
  launcherPage?: string;
  ipDetectionPage?: string;
  downloadPath?: string;
  amazonUrl?: string;
  message: string;
  connectedAt?: string | null;
  updatedAt: string;
};

export type ZiniaoSessionConnectInput = {
  browserId?: string;
  browserOauth?: string;
  browserName?: string;
  marketplace?: string;
  isHeadless?: boolean;
  readOnlyMode?: boolean;
};

export type ZiniaoWorkflowStep = {
  key: string;
  label: string;
  status: "pending" | "ready" | "running" | "succeeded" | "failed" | "blocked";
  message: string;
};

export type ZiniaoWorkflowState = {
  configured: boolean;
  serviceReachable: boolean;
  config: PublicZiniaoConfig;
  steps: ZiniaoWorkflowStep[];
  browserList: ZiniaoBrowserRecord[];
  lastResponse?: ZiniaoActionResponse;
};
