#!/bin/bash
# Renders + composes every clip one after another (single browser, low memory).
# Each clip gets a hard timeout and up to 3 attempts, so a hung browser cannot
# stall the whole run.
cd /workspace/chats/3f6641189140ea05652e380d || exit 1
export LD_LIBRARY_PATH=$PWD/.tools/libs/usr/lib/x86_64-linux-gnu
export PLAYWRIGHT_BROWSERS_PATH=$PWD/.tools/pw
N=$(python3 -c "import json;print(len(json.load(open('tools/shorts/clips.json'))))")
for i in $(seq 0 $((N-1))); do
  python3 -c "import json;c=json.load(open('tools/shorts/clips.json'));json.dump([c[$i]],open('/tmp/c$i.json','w'))"
  id=$(python3 -c "import json;print(json.load(open('/tmp/c$i.json'))[0]['id'])")
  if [ -s "tools/shorts/videos/$id.mp4" ]; then echo "== skip $id"; continue; fi
  need=$(python3 -c "import json;print(int(json.load(open('/tmp/c$i.json'))[0]['seconds']*30))")
  for attempt in 1 2 3; do
    have=$(ls "tools/shorts/frames/$id" 2>/dev/null | wc -l)
    if [ "$have" -ge "$need" ]; then break; fi
    rm -rf "tools/shorts/frames/$id"
    echo "== render $id attempt $attempt $(date -u +%H:%M:%S)"
    timeout 400 env W=640 H=360 CLIPS="$(cat /tmp/c$i.json)" WORKERS=1 \
      GAME_URL=http://127.0.0.1:5199/ node tools/shorts/render.mjs >> .tools/render_all.log 2>&1
    have=$(ls "tools/shorts/frames/$id" 2>/dev/null | wc -l)
    echo "   attempt $attempt got $have/$need"
    [ "$have" -ge "$need" ] && break
  done
  CLIPS_FILE=/tmp/c$i.json python3 tools/shorts/compose.py >> .tools/compose.log 2>&1
  echo "== done $id $(date -u +%H:%M:%S) $(du -h tools/shorts/videos/$id.mp4 2>/dev/null | cut -f1)"
done
echo "ALL DONE $(date -u)"
