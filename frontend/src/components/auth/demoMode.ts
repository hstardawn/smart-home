export function shouldShowDemoAccounts(search: string): boolean {
  return new URLSearchParams(search).get('demo') === '1';
}
