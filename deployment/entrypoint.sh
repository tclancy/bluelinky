#!/bin/bash
# Entrypoint script for fuel monitor container
# Ensures .env file exists and starts cron daemon

set -e

echo "Starting Fuel Monitor Container..."

# Check if .env file exists
if [ ! -f /app/.env ]; then
    echo "ERROR: .env file not found at /app/.env"
    echo "Please create .env file with required credentials:"
    echo "  BLUELINK_USERNAME"
    echo "  BLUELINK_PASSWORD"
    echo "  BLUELINK_PIN"
    echo "  ALERT_BACKEND (console or ntfy)"
    echo ""
    echo "For ntfy alerts, also add:"
    echo "  NTFY_URL"
    echo "  NTFY_USERNAME"
    echo "  NTFY_PASSWORD"
    exit 1
fi

echo "✓ Environment file found"

# Load and export environment variables
set -a; . /app/.env; set +a

if [ -z "$BLUELINK_USERNAME" ] || [ -z "$BLUELINK_PASSWORD" ] || [ -z "$BLUELINK_PIN" ]; then
    echo "ERROR: Missing required environment variables in .env"
    echo "Required: BLUELINK_USERNAME, BLUELINK_PASSWORD, BLUELINK_PIN"
    exit 1
fi

echo "✓ Required environment variables validated"

# Export all .env vars to /etc/environment so cron can read them
grep -v '^#' /app/.env | grep -v '^$' >> /etc/environment
echo "✓ Environment variables exported for cron"

# Run an initial check, and start cron whatever it says. Exiting here would hand
# the failure to compose's `restart: unless-stopped`, which logs in to Hyundai
# again every minute for as long as the API is down. Cron retries hourly.
echo ""
echo "Running initial fuel check..."
cd /app
if npx tsx monitor.ts; then
    echo ""
    echo "✓ Initial check successful"
else
    echo ""
    echo "✗ Initial check failed - see the error above. Cron will retry on the hour."
fi

# Start cron in the foreground
echo ""
echo "Starting cron daemon..."
echo "Fuel monitoring will run every hour at :00"
echo "Logs: /var/log/fuel-monitor/cron.log"
echo ""

# Touch log file to ensure it exists
touch /var/log/fuel-monitor/cron.log

# Start cron and tail the log file
cron && tail -f /var/log/fuel-monitor/cron.log
