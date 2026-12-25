# Firstline

Offline snowboard tracker for Cypress Mountain, BC. Records your speed, splits the day into runs and replays each one on the mountain. Rides stay on your phone.

Open the site once with internet, add it to your home screen, then open it from the new icon once before you go.

A website cannot track while the phone is locked.
The iPhone app in `ios/` can: GitHub builds it from the `iphone-app` branch and tests it in the simulator.
On the website, To record with the phone locked, use a GPS recorder app that saves GPX, such as Open GPX Tracker on iPhone, then press "Add a GPX file".

Run the tests with `node test.mjs`. Change the cache version in `sw.js` whenever a file changes.

Credits: trails and lifts © OpenStreetMap contributors (ODbL). Heights from Terrain Tiles on AWS. Barlow Condensed font under the SIL Open Font License (`barlow-OFL.txt`).
