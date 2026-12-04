#!/usr/bin/env bash
# Apply branch protection and repo settings for gaggiuino-mcp.
# Safe to re-run. Requires: gh authenticated with admin on the repo, repo already public,
# and the required status contexts below to have run at least once (so they exist).
#
# Required contexts and what each one stops from merging:
#   check     ci.yml        lint, test, typecheck, build, knip, boundaries
#                           (the `test` job) and the story smoke tests (the
#                           `stories` job); `check` aggregates the two
#   docker    docker.yml    a PR that breaks the image build
#   pr-title  pr-title.yml  a non-Conventional-Commit PR title, which squashes
#                           onto main as an unparseable subject and silently
#                           skips the release
#
# Step 5 also needs the three pull_request_target workflow files to keep the
# paths it names. See AGENTS.md "Required status checks".
set -euo pipefail

REPO="$(gh repo view --json nameWithOwner --jq '.nameWithOwner')"
echo "Configuring: ${REPO}"

# 1. Enable repo-level auto-merge (required for the Dependabot auto-merge workflow).
gh api -X PATCH "repos/${REPO}" -F allow_auto_merge=true >/dev/null
echo "  - auto-merge enabled"

# 2. Pin squash-merge commit titles to the PR title. release-please parses the
#    squashed commit subject; anything else silently skips releases.
gh api -X PATCH "repos/${REPO}" \
  -f squash_merge_commit_title=PR_TITLE \
  -f squash_merge_commit_message=PR_BODY >/dev/null
echo "  - squash merge pinned to PR_TITLE"

# 3. Set GitHub Pages build source to GitHub Actions (idempotent; ignore if already set).
gh api -X POST "repos/${REPO}/pages" -f build_type=workflow >/dev/null 2>&1 ||
  gh api -X PUT "repos/${REPO}/pages" -f build_type=workflow >/dev/null 2>&1 ||
  echo "  - Pages: already configured or needs manual enable in Settings > Pages"

# 4. Branch protection on main.
#    - require the "check", "docker" and "pr-title" statuses to pass (strict / up to date)
#    - require a PR before merging, 0 approvals (solo maintainer can self-merge)
#    - block force pushes and deletions; require conversation resolution
gh api -X PUT "repos/${REPO}/branches/main/protection" \
  -H "Accept: application/vnd.github+json" \
  --input - >/dev/null <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": ["check", "docker", "pr-title"]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": 0,
    "dismiss_stale_reviews": true
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
echo "  - branch protection applied to main"

# 5. Allow pull_request_target for the three workflows that use it. Since
#    2 December 2026, GitHub blocks that event by default in a public repo
#    unless an Actions event policy allows it. A blocked run fails at startup
#    and cannot be re-run, so pr-title (a required context) never reports and
#    every PR stays blocked. The policy targets the files by path, and its
#    event rule is an allowlist for them, so it must name every event they
#    use: today only pull_request_target. Matched by name so a re-run updates
#    the policy instead of adding a second one.
POLICY_NAME="Allow pull_request_target for the PR title and Dependabot workflows"
POLICY_API_VERSION="X-GitHub-Api-Version: 2026-03-10"
POLICY_ID="$(gh api -H "${POLICY_API_VERSION}" \
  "repos/${REPO}/actions/policies?has_parents=false&per_page=100" \
  --jq ".policies[] | select(.name == \"${POLICY_NAME}\") | .id" | head -n 1)"
POLICY_BODY="$(cat <<JSON
{
  "name": "${POLICY_NAME}",
  "enforcement": "active",
  "conditions": {
    "workflow_path": {
      "include": [
        ".github/workflows/pr-title.yml",
        ".github/workflows/dependabot-auto-merge.yml",
        ".github/workflows/dependabot-autofix.yml"
      ],
      "exclude": []
    }
  },
  "rules": [
    {
      "type": "restrict_action_events",
      "parameters": { "allowed_events": ["pull_request_target"] }
    }
  ]
}
JSON
)"
if [ -n "${POLICY_ID}" ]; then
  gh api -X PUT -H "${POLICY_API_VERSION}" \
    "repos/${REPO}/actions/policies/${POLICY_ID}" --input - >/dev/null <<<"${POLICY_BODY}"
  echo "  - Actions policy ${POLICY_ID} updated: pull_request_target allowed for 3 workflows"
else
  gh api -X POST -H "${POLICY_API_VERSION}" \
    "repos/${REPO}/actions/policies" --input - >/dev/null <<<"${POLICY_BODY}"
  echo "  - Actions policy created: pull_request_target allowed for 3 workflows"
fi

echo "Done. Verify: gh api repos/${REPO}/branches/main/protection --jq '.required_status_checks'"
