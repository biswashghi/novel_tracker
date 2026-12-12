// App Store Connect screenshot specifications, in native pixels.
// https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications
export const duoDisplays = {
  outer: { width: 1398, height: 2034, screen: "1", pose: "closed" },
  inner: { width: 2853, height: 2007, screen: "3", pose: "open" },
};

export function duoProfiles(preview = false) {
  return Object.entries(duoDisplays).flatMap(([side, display]) =>
    (preview ? [false, true] : [false]).map((rotate) => {
      const width = rotate ? display.height : display.width;
      const height = rotate ? display.width : display.height;
      const key = "duo-" + side;
      return {
        key,
        name: "NT-" + key,
        deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo",
        folder: key + (rotate ? "-rotated" : ""),
        size: width + "x" + height,
        side,
        screen: display.screen,
        pose: display.pose,
        ...(preview && {
          browser: true,
          viewport: { width: width / 3, height: height / 3 },
        }),
      };
    }),
  );
}
