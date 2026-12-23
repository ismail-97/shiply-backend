# The backup job: pg_dump (same major version as the database) and rclone. See docs/DEPLOYMENT.md.
FROM postgres:17-alpine
RUN apk add --no-cache rclone curl
COPY backup.sh restore.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/restore.sh
# The base image would start a database server.
ENTRYPOINT []
USER postgres
CMD ["backup.sh"]
