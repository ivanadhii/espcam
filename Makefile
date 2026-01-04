rebuild:
	docker compose down && docker compose up -d --build

logs:
	docker logs -f esp32cam-viewer
run:
	docker compose up -d
