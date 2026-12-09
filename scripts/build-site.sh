#!/usr/bin/env bash
# 사이트를 빌드하고, 결과(out/)가 용량 기준(RETENTION_MAX_SITE_MB, 기본 900MB)을 넘으면
# 실제 크기로 예상치를 보정해 가장 오래된 날짜를 더 지운 뒤 다시 빌드합니다. (GitHub Pages 한도 1GB)
set -euo pipefail

limit_mb="${RETENTION_MAX_SITE_MB:-900}"
npm run build
site_bytes="$(du -sb out | cut -f1)"
echo "Built site size: $((site_bytes / 1048576))MB (limit ${limit_mb}MB)"
if [ "$site_bytes" -le $((limit_mb * 1048576)) ]; then
  exit 0
fi

echo "::warning::Built site is ${site_bytes} bytes (over ${limit_mb}MB). Pruning the oldest dates using the measured size and rebuilding."
npm run data:prune -- --site-bytes="$site_bytes"
npm run status:update
npm run data:status

if [ "${COMMIT_DATA:-0}" = "1" ]; then
  git config user.name "github-actions[bot]"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  git add data
  if ! git diff --cached --quiet; then
    git commit -m "Prune oldest collected data to fit the site size limit"
    for attempt in 1 2 3; do
      if git pull --rebase --autostash origin "${GITHUB_REF_NAME:-main}" && git push; then
        break
      fi
      if [ "$attempt" -eq 3 ]; then
        echo "::error::Failed to push pruned data after ${attempt} attempts."
        exit 1
      fi
      sleep $((attempt * 10))
    done
  fi
fi

rm -rf out
npm run build
site_bytes="$(du -sb out | cut -f1)"
echo "Rebuilt site size: $((site_bytes / 1048576))MB"
if [ "$site_bytes" -gt $((1024 * 1048576)) ]; then
  echo "::error::The site is still over the GitHub Pages 1GB limit. Lower RETENTION_MAX_SITE_MB or RETENTION_KEEP_MIN_DAYS."
  exit 1
fi
