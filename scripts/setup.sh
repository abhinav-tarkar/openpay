#!/bin/sh
# Creates .env from .env.example with freshly generated secrets.
# Safe to re-run: an existing .env is never overwritten (rotating MASTER_KEY would make stored secrets unreadable).
set -eu
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  echo ".env already exists; leaving it unchanged."
  exit 0
fi

rand() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32
  elif command -v node >/dev/null 2>&1; then node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))'
  else head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

cp .env.example .env
for key in MASTER_KEY SESSION_SECRET BANK_SIM_SECRET POSTGRES_PASSWORD; do
  value=$(rand)
  # Replace the whole line (keeps the file portable across GNU and BSD sed).
  tmp=$(mktemp)
  awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k {print k "=" v; next} {print}' .env > "$tmp" && mv "$tmp" .env
done
chmod 600 .env
echo "Created .env with random MASTER_KEY, SESSION_SECRET, BANK_SIM_SECRET and POSTGRES_PASSWORD."
echo "Next: docker compose up --build"
