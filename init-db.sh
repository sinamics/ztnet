#!/bin/bash

# Enable error handling and debug tracing
set -e
# set -x  ( DEBUG )

error_handling() {
    echo "An error occurred. Exiting..."
    exit 1
}
# trap errors
trap error_handling ERR

cmd="$@"

# Percent-encode a value so it can be used as one part of a connection URL.
# Passed through the environment to keep the password out of the process list.
url_encode() {
  VALUE="$1" node -p 'encodeURIComponent(process.env.VALUE)'
}

# The POSTGRES_* variables hold plain values, the same ones the postgres image uses.
# Assigned before the heredoc, because a failure inside it would go unnoticed.
db_user=$(url_encode "$POSTGRES_USER")
db_password=$(url_encode "$POSTGRES_PASSWORD")
db_name=$(url_encode "$POSTGRES_DB")

# Create .env file
echo "Creating .env file..."
cat << EOF > .env
DATABASE_URL=postgresql://${db_user}:${db_password}@${POSTGRES_HOST}:${POSTGRES_PORT}/${db_name}?schema=public
ZT_ADDR=${ZT_ADDR}
NEXT_PUBLIC_APP_VERSION=${NEXT_PUBLIC_APP_VERSION}
EOF

# config
envFilename='.env'
nextFolder='.next'

# Currently not in use. 
function apply_path {
  # echo "Applying path..."
  while read line; do
    if [ "${line:0:1}" == "#" ] || [ "${line}" == "" ]; then
      continue
    fi
    configName="$(cut -d'=' -f1 <<<"$line")"
    configValue="$(cut -d'=' -f2 <<<"$line")"
    envValue="${!configName}";

    if [ -n "$configValue" ] && [ -n "$envValue" ]; then
      echo "Replace: ${configValue} with: ${envValue}"
      find $nextFolder \( -type d -name .git -prune \) -o -type f -print0 | xargs -0 sed -i "s#$configValue#$envValue#g"
    fi
  done < $envFilename
}

# apply_path

until PGPASSWORD=$POSTGRES_PASSWORD psql -h "$POSTGRES_HOST" -p "$POSTGRES_PORT" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c '\q'; do
  echo "Postgres is unavailable - sleeping"
  sleep 1
done

# apply migrations to the database
echo "Applying migrations to the database..."
npx prisma migrate deploy
echo "Migrations applied successfully!"

# seed the database
echo "Seeding the database..."
npx prisma db seed
echo "Database seeded successfully!"

echo "Executing command"
exec $cmd
