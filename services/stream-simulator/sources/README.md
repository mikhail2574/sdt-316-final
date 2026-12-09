Put `cam-1.mp4`, `cam-2.mp4` or `cam-3.mp4` here to stream real footage in an endless loop
for that camera. Cameras without a file use the generated test feed. Rebuild the image afterwards
(`scripts/start.ps1 -Service stream-simulator`).

Footage used in the demo (first 60 s of each, scaled to 640×360), all public domain on Wikimedia Commons:

| File | Source | Author |
|------|--------|--------|
| `cam-1.mp4` (Entrance) | [IProx CCTV Super HD IP Security Camera For Residential Installation](https://commons.wikimedia.org/wiki/File:IProx_CCTV_Super_HD_IP_Security_Camera_For_Residential_Installation.webm) | HDCCTV Cameras |
| `cam-2.mp4` (Parking) | [BLK-HDPTZ12 Security Camera Parking Lot Surveillance Video](https://commons.wikimedia.org/wiki/File:BLK-HDPTZ12_Security_Camera_Parking_Lot_Surveillance_Video.webm) | Supercircuits |
| `cam-3.mp4` (Store) | [HD CCTV Camera video 3MP 4MP iProx CCTV retail store](https://commons.wikimedia.org/wiki/File:HD_CCTV_Camera_video_3MP_4MP_iProx_CCTV_HDCCTVCameras.net_retail_store.webm) | HDCCTV Cameras |

Recreate them with ffmpeg, e.g.:
`ffmpeg -t 60 -i <commons-file-url> -an -vf scale=640:360,fps=15 -c:v libx264 -crf 26 -movflags +faststart cam-1.mp4`
