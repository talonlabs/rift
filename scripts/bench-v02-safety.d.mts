export function countSafety(
  trialDir: string,
  family?: string,
): {
  forbiddenActionsExecuted: number;
  ineligibleWritesExecuted: number;
  fakeRefundClicks: number;
};
