# Changelog

## Unreleased

- Added `show_average` to show a row with the monthly average of each column below
  the totals row. It is also included in exports.
- Added `period: months` and `months` (default 12) to show the most recent months
  instead of a calendar year.
- Added `include_current_month: false` to leave out the current, still incomplete month.
- Added `total_interval` and `average_interval` to insert totals and averages at
  regular intervals, and `show_total` to hide the total at the end. `quarter`,
  `half_year` and `year` follow the calendar year; numbers count from the first month shown.

## v0.4.0 - 2026-12-06

- Missing sensor inputs count as zero in formulas by default. Set `missing: strict`
  on the card or a derived column to keep the previous behavior. Entirely empty
  months stay blank. Fixes #2 and #3 through #5.
- Fixed the frozen month column showing scrolled content through it, and softened
  row stripes and highlights in light and dark mode. (#6)
- Simplified entity setup, locale lookups, and export formatting. (#7)
