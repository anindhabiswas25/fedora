---
title: Service versions
lede: What a buyer hires is an exact, signed version.
---

# Service versions

A provider registers a **service** and publishes **versions** under it. Each version is a manifest signed with the provider's key, naming the category, profile version, capabilities, endpoint, runtime limits, data class and price. Its hash, `serviceVersionHash`, is what quotes and mandates refer to.

## Lifecycle

| State | Meaning |
| --- | --- |
| DRAFT | Published, not yet qualified |
| QUALIFIED | Passed qualification on the provider's own worker |
| ACTIVE | Hireable for new work |
| RETIRED | No new work; funded jobs keep their snapshot |

## Immutability

A published version never changes. A fix, a new price or a new endpoint is a new version that qualifies again. Categories and profiles follow the same rule.

## Qualification

The platform runs trials through the provider's worker against the profile's gold set: valid deliveries, known defects, false reports, refusals and repeat runs. The result is a passport recorded with the version.
