import { getMe, onMe, parseMe, setMe } from "../lib/me";

test("the role and caught state come from the server's me", () => {
  expect(parseMe({ id: 3, username: "lena", displayName: "Lena", role: "hunted", caughtAt: 1700000000000 })).toEqual({
    id: 3,
    username: "lena",
    displayName: "Lena",
    role: "hunted",
    caughtAt: 1700000000000,
  });
});

test("an unknown role is crew, a missing display name is the username, free is null", () => {
  expect(parseMe({ id: 1, username: "regie", role: "director" })).toEqual({
    id: 1,
    username: "regie",
    displayName: "regie",
    role: "crew",
    caughtAt: null,
  });
});

test("anything that is no account is ignored and keeps the last one", () => {
  expect(parseMe(null)).toBeNull();
  expect(parseMe({ username: "x" })).toBeNull();
  setMe({ id: 2, username: "jaeger", role: "hunter" });
  setMe({ nope: true });
  expect(getMe()?.username).toBe("jaeger");
});

test("listeners hear every change", () => {
  const heard: (string | null)[] = [];
  const stop = onMe((me) => heard.push(me ? `${me.username}:${me.caughtAt ?? "frei"}` : null));
  setMe({ id: 3, username: "lena", role: "hunted", caughtAt: null });
  setMe({ id: 3, username: "lena", role: "hunted", caughtAt: 5 });
  stop();
  setMe({ id: 3, username: "lena", role: "hunted", caughtAt: null });
  expect(heard).toEqual(["lena:frei", "lena:5"]);
});
