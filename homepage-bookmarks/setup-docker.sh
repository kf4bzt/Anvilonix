#!/bin/bash

set -e

echo "╔════════════════════════════════════════════════════════╗"
echo "║   HOMEPAGE BOOKMARKS - DOCKER COMPOSE SETUP           ║"
echo "╚════════════════════════════════════════════════════════╝"
echo ""

# Check if docker and docker-compose are installed
echo "Step 1: Checking prerequisites..."
if ! command -v docker &> /dev/null; then
  echo "✗ Docker is not installed"
  echo "  Install from: https://docs.docker.com/engine/install/"
  exit 1
fi
echo "✓ Docker found: $(docker --version)"

if ! command -v docker-compose &> /dev/null; then
  echo "✗ Docker Compose is not installed"
  echo "  Install from: https://docs.docker.com/compose/install/"
  exit 1
fi
echo "✓ Docker Compose found: $(docker-compose --version)"
echo ""

# Check if config.json exists
echo "Step 2: Checking configuration..."
if [ ! -f "config.json" ]; then
  echo "✗ config.json not found"
  echo "  Creating from template..."
  if [ ! -f "config.example.json" ]; then
    echo "✗ config.example.json not found"
    exit 1
  fi
  cp config.example.json config.json
  # Generate random session secret
  SESSION_SECRET=$(openssl rand -hex 16)
  sed -i "s/change-me-to-a-random-32-char-string-xxxxxxxxxxxxxxxx/$SESSION_SECRET/" config.json
  echo "✓ config.json created with random session secret"
fi
echo "✓ Configuration ready"
echo ""

# Create data directory
echo "Step 3: Setting up data directory..."
mkdir -p data
echo "✓ Data directory ready"
echo ""

# Build the image
echo "Step 4: Building Docker image..."
echo "  This may take a minute..."
docker-compose build --no-cache
echo "✓ Image built successfully"
echo ""

# Stop any existing container
echo "Step 5: Stopping existing container (if any)..."
docker-compose stop 2>/dev/null || true
docker-compose rm -f 2>/dev/null || true
echo "✓ Ready for fresh start"
echo ""

# Start the container
echo "Step 6: Starting container..."
docker-compose up -d
sleep 3
echo "✓ Container started"
echo ""

# Verify it's running
echo "Step 7: Verifying deployment..."
if docker-compose ps | grep -q "Up"; then
  echo "✓ Container is running"
else
  echo "✗ Container failed to start"
  docker-compose logs
  exit 1
fi
echo ""

# Test the app
echo "Step 8: Testing application..."
if timeout 5 curl -s http://localhost:3000/api/auth/check > /dev/null 2>&1; then
  echo "✓ API is responding"
else
  echo "✗ API is not responding"
  docker-compose logs
  exit 1
fi
echo ""

# Show access information
echo "╔════════════════════════════════════════════════════════╗"
echo "║              ✓ SETUP COMPLETE                         ║"
echo "╚════════════════════════════════════════════════════════╝"
echo ""
echo "Access the app:"
echo "  • Browser: http://localhost:3000"
echo "  • Network: http://$(hostname -I | awk '{print $1}'):3000"
echo ""
echo "Default credentials:"
echo "  • Username: admin"
echo "  • Password: password"
echo ""
echo "Useful commands:"
echo "  • View logs:      docker-compose logs -f"
echo "  • Stop:           docker-compose stop"
echo "  • Restart:        docker-compose restart"
echo "  • Remove:         docker-compose down"
echo ""
echo "More info: See DOCKER_COMPOSE.md"
