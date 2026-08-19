export type AmazonCsvCoreInputs = {
  listingCsv: string;
  targetingCsv: string;
  inventoryCsv: string;
  businessReportCsv: string;
};

export function getAmazonCsvCoreCoverage(input: AmazonCsvCoreInputs) {
  const count = Object.values(input).filter((value) => value.trim().length > 0).length;
  return {
    count,
    total: 4,
    ready: count === 4
  };
}
