// One channel's 7-byte status record, the same on every Maestro: position u16, target u16,
// speed u16, acceleration u8, little-endian (SDK ServoStatus). The Micro's GET_VARIABLES reply
// holds one per channel after its other variables; a Mini's GET_SERVO_SETTINGS reply is only these.
export const SERVO_STATUS_BYTES = 7;

// The records for channels 0 to count − 1, starting at byte offset in view (a DataView).
export const servoStatuses = (view, offset, count) => Array.from({ length: count }, (_, ch) => {
  const o = offset + SERVO_STATUS_BYTES * ch;
  return { position: view.getUint16(o, true), target: view.getUint16(o + 2, true),
    speed: view.getUint16(o + 4, true), accel: view.getUint8(o + 6) };
});
