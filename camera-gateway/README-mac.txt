Ayonix Camera Gateway — macOS Installation
==========================================

1. INSTALL
   Drag the "AyonixCameraGateway" folder to your Applications folder
   (or any location you prefer).

2. PAIR WITH YOUR ACCOUNT
   Open Terminal and navigate to the gateway folder:
     cd /path/to/AyonixCameraGateway

   Run the pairing command with the code from your dashboard:
     ./ayonix-camera-gateway-macos-arm64 pair --code YOUR_CODE
     (use ayonix-camera-gateway-macos-x64 on Intel Macs)

   This creates a .env file with your credentials.

3. START THE GATEWAY
   Double-click "start-gateway.command" or run from Terminal:
     ./ayonix-camera-gateway-macos-arm64

   The gateway will connect to the Ayonix cloud and begin
   polling for camera discovery and snapshot commands.

4. REQUIREMENTS
   - macOS 12.0 (Monterey) or later
   - Network access to your IP cameras (same LAN)
   - Outbound HTTPS access to the Ayonix cloud

5. TROUBLESHOOTING
   - If "start-gateway.command" won't open, right-click → Open
   - If macOS blocks the binary: System Settings → Privacy & Security → Allow
   - Logs are printed to the terminal window

For support, visit https://ayonix.com/support
