"""
Face processing on the device, for the cameras the server says it hosts.

An AI box or NVR running this agent is given cameras and a role for each
(GET /gateways/<id>/config):

  detection    find and track faces; send the best view of each track, with
               its five landmarks, to the server, which extracts and matches
  extraction   also make the face template here, with the device's own
               engine; the server matches it
  recognition  match here too, against a copy of the gallery kept in sync;
               the server records the result and raises the alerts

`manager.EdgeManager` runs it all; the rest are its parts. Nothing here runs
until the device is paired and the server gives it a camera with a role.
"""
