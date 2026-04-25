/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 AccountSwitcher contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { definePluginSettings } from "@api/Settings";
import { UserAreaButton, UserAreaRenderProps } from "@api/UserArea";
import { Button } from "@components/Button";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { find, findByPropsLazy, findStore } from "@webpack";
import { Forms, React, showToast, TextInput, Toasts, UserStore, useState } from "@webpack/common";

interface SavedAccount {
    id: string;
    name: string;
    avatar?: string;
    token?: string;
    keybind: string[];
    native?: boolean;
}

const AccountManager = findByPropsLazy("loginToken") as { loginToken(token: string): void; };
const TokenModule = findByPropsLazy("getToken") as { getToken(): string | null | undefined; };

type DiscordAccountUser = {
    id?: string;
    username?: string;
    globalName?: string;
    global_name?: string;
    discriminator?: string;
    avatar?: string;
    getAvatarURL?: (guildId?: string, size?: number, animated?: boolean) => string;
    user?: DiscordAccountUser;
};

type MultiAccountStore = {
    getUsers?: () => DiscordAccountUser[] | Record<string, DiscordAccountUser>;
    getValidUsers?: () => DiscordAccountUser[] | Record<string, DiscordAccountUser>;
};

type MultiAccountActions = {
    switchAccount?: (userId: string) => void | Promise<void>;
};

let cachedPassword: string | null = null;

const settings = definePluginSettings({
    accounts: {
        type: OptionType.COMPONENT,
        default: [] as SavedAccount[],
        component: AccountSwitcherSettings
    },
    encrypted: {
        type: OptionType.COMPONENT,
        default: false,
        component: () => null
    },
    encTest: {
        type: OptionType.COMPONENT,
        default: "",
        component: () => null
    },
    pluginsToRestart: {
        type: OptionType.COMPONENT,
        default: [] as string[],
        component: () => null
    }
});

function AccountSwitcherIcon({ className }: { className?: string; }) {
    return (
        <svg className={className} width="20" height="20" viewBox="0 0 24 24" aria-hidden>
            <path fill="currentColor" d="M7.5 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Zm9 1a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7ZM1.5 20.2c0-4 2.6-7.2 6-7.2s6 3.2 6 7.2c0 .4-.3.8-.8.8H2.3c-.5 0-.8-.4-.8-.8Zm11.8.8c.1-.3.2-.5.2-.8 0-2.2-.7-4.3-1.9-5.9 1.1-.8 2.7-1.3 4.4-1.3 3.6 0 6.5 2.4 6.5 5.4v1.8c0 .4-.3.8-.8.8h-8.4Z" />
        </svg>
    );
}

function cloneAccounts() {
    return [...(settings.store.accounts ?? [])] as SavedAccount[];
}

function setAccounts(accounts: SavedAccount[]) {
    settings.store.accounts = accounts;
}

function getMultiAccountStore(): MultiAccountStore | null {
    try {
        return findStore("MultiAccountStore") as MultiAccountStore;
    } catch {
        return null;
    }
}

function getMultiAccountActions(): MultiAccountActions | null {
    return find(
        module => typeof module?.switchAccount === "function"
            && (typeof module?.removeAccount === "function"
                || typeof module?.login === "function"
                || typeof module?.validateUsers === "function"),
        { isIndirect: true }
    ) as MultiAccountActions | null;
}

function getNativeUsers() {
    const store = getMultiAccountStore();
    const rawUsers = store?.getValidUsers?.() ?? store?.getUsers?.();
    const users = Array.isArray(rawUsers) ? rawUsers : Object.values(rawUsers ?? {});

    return users
        .map(account => account?.user ?? account)
        .filter((user): user is DiscordAccountUser => Boolean(user?.id));
}

function getNativeAccountName(user: DiscordAccountUser) {
    const globalName = user.globalName ?? user.global_name;
    if (globalName && user.username) return `${globalName} (@${user.username})`;
    if (user.discriminator && user.discriminator !== "0") return `${user.username}#${user.discriminator}`;
    return user.username ?? user.id ?? "Unknown Account";
}

function getNativeAvatar(user: DiscordAccountUser) {
    if (user.getAvatarURL) return user.getAvatarURL(void 0, 128, true);
    if (user.avatar && user.id) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`;
}

function getDefaultKeybind(index: number) {
    const keyNumber = (index + 1) <= 9 ? index + 1 : 0;
    return ["ALT", `DIGIT${keyNumber}`];
}

function syncNativeAccounts() {
    const nativeUsers = getNativeUsers();
    if (!nativeUsers.length) return false;

    const accounts = cloneAccounts();
    let changed = false;

    for (const user of nativeUsers) {
        const id = user.id!;
        const existing = accounts.find(account => account.id === id);
        if (existing) {
            const name = getNativeAccountName(user);
            const avatar = getNativeAvatar(user);

            if (existing.native && (existing.name !== name || existing.avatar !== avatar)) {
                existing.name = name;
                existing.avatar = avatar;
                changed = true;
            }

            continue;
        }

        accounts.push({
            id,
            name: getNativeAccountName(user),
            avatar: getNativeAvatar(user),
            keybind: getDefaultKeybind(accounts.length),
            native: true
        });
        changed = true;
    }

    if (changed) setAccounts(accounts);
    return changed;
}

function normalizeKeyName(event: KeyboardEvent) {
    if (event.code.startsWith("Digit") || event.code.startsWith("Numpad") || event.code.startsWith("Key")) {
        return event.code.toUpperCase();
    }

    if (event.key === " ") return "SPACE";
    return event.key.toUpperCase();
}

function eventToKeybind(event: KeyboardEvent) {
    const keys: string[] = [];
    if (event.ctrlKey) keys.push("CTRL");
    if (event.metaKey) keys.push("META");
    if (event.altKey) keys.push("ALT");
    if (event.shiftKey) keys.push("SHIFT");

    const main = normalizeKeyName(event);
    if (!["CONTROL", "SHIFT", "ALT", "META"].includes(main)) keys.push(main);

    return keys;
}

function keybindLabel(keybind: string[]) {
    if (!keybind?.length) return "Unassigned";

    return keybind
        .map(key => key.replace(/^KEY/, "").replace(/^DIGIT/, ""))
        .join(" + ");
}

function matchesKeybind(event: KeyboardEvent, keybind: string[]) {
    if (!keybind?.length) return false;

    const pressed = eventToKeybind(event);
    return keybind.length === pressed.length && keybind.every(key => pressed.includes(key));
}

function shouldIgnoreKeybindTarget(target: EventTarget | null) {
    if (!(target instanceof HTMLElement)) return false;

    const tag = target.tagName;
    return target.isContentEditable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function encodeBase64(bytes: Uint8Array) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
    const binary = atob(text);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

async function getKey(password: string, salt: Uint8Array<ArrayBuffer>) {
    const baseKey = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(password),
        "PBKDF2",
        false,
        ["deriveKey"]
    );

    return crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
        baseKey,
        { name: "AES-CBC", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

async function encryptToken(token: string, password: string) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(16));
    const key = await getKey(password, salt);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(
        { name: "AES-CBC", iv },
        key,
        new TextEncoder().encode(token)
    ));

    return `v1:${encodeBase64(salt)}:${encodeBase64(iv)}:${encodeBase64(encrypted)}`;
}

async function decryptToken(payload: string, password: string) {
    const [version, saltText, ivText, encryptedText] = payload.split(":");
    if (version !== "v1" || !saltText || !ivText || !encryptedText) {
        throw new Error("Unsupported encrypted token format");
    }

    const key = await getKey(password, decodeBase64(saltText));
    const decrypted = await crypto.subtle.decrypt(
        { name: "AES-CBC", iv: decodeBase64(ivText) },
        key,
        decodeBase64(encryptedText)
    );

    return new TextDecoder().decode(decrypted);
}

function getCurrentAccountName(user: any) {
    if (user.tag) return user.tag;
    if (user.globalName) return `${user.globalName} (@${user.username})`;
    if (user.discriminator && user.discriminator !== "0") return `${user.username}#${user.discriminator}`;
    return user.username ?? user.id;
}

function getCurrentToken() {
    return TokenModule.getToken?.();
}

function askPassword(title: string, body?: React.ReactNode, secondInput = false): Promise<string | [string, string]> {
    return new Promise((resolve, reject) => {
        openModal(props => {
            const [password, setPassword] = useState("");
            const [repeat, setRepeat] = useState("");

            return (
                <ModalRoot {...props} size={ModalSize.SMALL}>
                    <ModalHeader>
                        <Forms.FormTitle>{title}</Forms.FormTitle>
                        <ModalCloseButton onClick={() => {
                            props.onClose();
                            reject(new Error("cancelled"));
                        }} />
                    </ModalHeader>
                    <ModalContent className="vc-account-switcher-modal">
                        {body && <Forms.FormText>{body}</Forms.FormText>}
                        <TextInput
                            autoFocus
                            type="password"
                            placeholder="Password"
                            value={password}
                            onChange={setPassword}
                            onKeyDown={e => {
                                if (e.key === "Enter" && !secondInput) {
                                    closeModalAndResolve(props.onClose, resolve, password);
                                }
                            }}
                        />
                        {secondInput && (
                            <TextInput
                                type="password"
                                placeholder="Repeat password"
                                value={repeat}
                                onChange={setRepeat}
                                onKeyDown={e => {
                                    if (e.key === "Enter") {
                                        closeModalAndResolve(props.onClose, resolve, [password, repeat]);
                                    }
                                }}
                            />
                        )}
                    </ModalContent>
                    <ModalFooter>
                        <Button onClick={() => closeModalAndResolve(props.onClose, resolve, secondInput ? [password, repeat] : password)}>
                            Confirm
                        </Button>
                    </ModalFooter>
                </ModalRoot>
            );
        }, {
            onCloseCallback: () => reject(new Error("cancelled"))
        });
    });
}

function closeModalAndResolve<T>(close: () => void, resolve: (value: T) => void, value: T) {
    close();
    resolve(value);
}

async function requirePassword() {
    if (!settings.store.encrypted) return null;
    if (cachedPassword) return cachedPassword;

    const password = await askPassword("Password required") as string;
    if (await decryptToken(settings.store.encTest, password) !== "test") {
        showToast("Wrong password", Toasts.Type.FAILURE);
        throw new Error("Wrong password");
    }

    cachedPassword = password;
    return password;
}

async function addCurrentAccount() {
    const user = UserStore.getCurrentUser();
    const token = getCurrentToken();
    if (!user || !token) {
        showToast("Could not read the current account token.", Toasts.Type.FAILURE);
        return;
    }

    const accounts = cloneAccounts();
    if (accounts.some(account => account.id === user.id)) {
        showToast("This account is already saved.", Toasts.Type.FAILURE);
        return;
    }

    const password = await requirePassword();
    const account: SavedAccount = {
        id: user.id,
        name: getCurrentAccountName(user),
        avatar: user.getAvatarURL?.(void 0, 128, true),
        keybind: getDefaultKeybind(accounts.length),
        token: password ? await encryptToken(token, password) : token
    };

    setAccounts([...accounts, account]);
    showToast(`Saved ${account.name}.`, Toasts.Type.SUCCESS);
}

async function login(account: SavedAccount) {
    const currentUser = UserStore.getCurrentUser();
    if (currentUser?.id === account.id) {
        showToast(`Already using ${account.name}.`, Toasts.Type.MESSAGE);
        return;
    }

    try {
        if (account.native && !account.token) {
            const actions = getMultiAccountActions();
            if (!actions?.switchAccount) throw new Error("Discord account switcher action was not found");

            await actions.switchAccount(account.id);
            return;
        }

        if (!account.token) throw new Error("This account has no saved token");

        const password = await requirePassword();
        AccountManager.loginToken(password ? await decryptToken(account.token, password) : account.token);
    } catch (error) {
        if ((error as Error).message !== "cancelled") {
            showToast("Could not switch accounts.", Toasts.Type.FAILURE);
            console.error("[AccountSwitcher]", error);
        }
    }
}

function openAccountSwitcherModal() {
    syncNativeAccounts();

    openModal(props => (
        <ModalRoot {...props} size={ModalSize.SMALL}>
            <ModalHeader>
                <Forms.FormTitle>Switch Account</Forms.FormTitle>
                <ModalCloseButton onClick={props.onClose} />
            </ModalHeader>
            <ModalContent className="vc-account-switcher-modal">
                <AccountList onChange={() => undefined} onLogin={account => {
                    props.onClose();
                    void login(account);
                }} />
            </ModalContent>
            <ModalFooter>
                <Button onClick={() => void addCurrentAccount()}>
                    Save Current
                </Button>
                <Button variant="secondary" onClick={() => AccountManager.loginToken("")}>
                    Log Out
                </Button>
            </ModalFooter>
        </ModalRoot>
    ));
}

function AccountList({ onChange, onLogin }: { onChange(): void; onLogin(account: SavedAccount): void; }) {
    const accounts = settings.use(["accounts"]).accounts as SavedAccount[];
    const [recordingId, setRecordingId] = useState<string | null>(null);

    React.useEffect(() => {
        if (!recordingId) return;

        const onKeyDown = (event: KeyboardEvent) => {
            event.preventDefault();
            event.stopPropagation();

            const keys = eventToKeybind(event);
            if (!keys.length) return;

            setAccounts(cloneAccounts().map(account => (
                account.id === recordingId ? { ...account, keybind: keys } : account
            )));
            setRecordingId(null);
            onChange();
        };

        document.addEventListener("keydown", onKeyDown, true);
        return () => document.removeEventListener("keydown", onKeyDown, true);
    }, [recordingId]);

    if (!accounts.length) {
        return <Forms.FormText>No saved accounts yet.</Forms.FormText>;
    }

    return (
        <div className="vc-account-switcher-list">
            {accounts.map(account => (
                <div className="vc-account-switcher-row" key={account.id}>
                    <img className="vc-account-switcher-avatar" src={account.avatar} alt="" />
                    <div className="vc-account-switcher-account">
                        <div className="vc-account-switcher-name">{account.name}</div>
                        <div className="vc-account-switcher-id">
                            {account.native && !account.token ? "Discord account switcher" : account.id}
                        </div>
                    </div>
                    <Button size="small" onClick={() => onLogin(account)}>
                        Switch
                    </Button>
                    <Button
                        size="small"
                        variant="secondary"
                        onClick={() => setRecordingId(account.id)}
                    >
                        {recordingId === account.id ? "Press keys" : keybindLabel(account.keybind)}
                    </Button>
                    <Button
                        size="small"
                        variant="dangerPrimary"
                        disabled={account.native && !account.token}
                        onClick={() => {
                            setAccounts(cloneAccounts().filter(saved => saved.id !== account.id));
                            onChange();
                        }}
                    >
                        Remove
                    </Button>
                </div>
            ))}
        </div>
    );
}

function AccountSwitcherSettings() {
    const { encrypted } = settings.use(["encrypted"]);
    const [, rerender] = useState(0);

    const forceUpdate = () => rerender(n => n + 1);

    React.useEffect(() => {
        if (syncNativeAccounts()) forceUpdate();
    }, []);

    async function toggleEncryption(next: boolean) {
        if (next === settings.store.encrypted) return;

        try {
            if (next) {
                const [password, repeat] = await askPassword("Set Password", "Saved tokens will be encrypted with this password.", true) as [string, string];
                if (!password || password !== repeat) {
                    showToast("Passwords do not match.", Toasts.Type.FAILURE);
                    return;
                }

                settings.store.accounts = await Promise.all(cloneAccounts().map(async account => ({
                    ...account,
                    token: account.token ? await encryptToken(account.token, password) : account.token
                })));
                settings.store.encTest = await encryptToken("test", password);
                settings.store.encrypted = true;
                cachedPassword = password;
            } else {
                const password = await requirePassword();
                if (!password) return;

                settings.store.accounts = await Promise.all(cloneAccounts().map(async account => ({
                    ...account,
                    token: account.token ? await decryptToken(account.token, password) : account.token
                })));
                settings.store.encTest = "";
                settings.store.encrypted = false;
                cachedPassword = null;
            }

            forceUpdate();
        } catch (error) {
            if ((error as Error).message !== "cancelled") {
                showToast("Could not update encryption.", Toasts.Type.FAILURE);
                console.error("[AccountSwitcher]", error);
            }
        }
    }

    return (
        <div className="vc-account-switcher-settings">
            <div className="vc-account-switcher-actions">
                <Button onClick={() => void addCurrentAccount().then(forceUpdate)}>
                    Save Current Account
                </Button>
                <Button variant="secondary" onClick={() => AccountManager.loginToken("")}>
                    Log Out
                </Button>
                <Button variant={encrypted ? "dangerPrimary" : "primary"} onClick={() => void toggleEncryption(!encrypted)}>
                    {encrypted ? "Disable Encryption" : "Enable Encryption"}
                </Button>
            </div>
            <AccountList onChange={forceUpdate} onLogin={account => void login(account)} />
        </div>
    );
}

function AccountSwitcherButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    return (
        <UserAreaButton
            tooltipText={hideTooltips ? void 0 : "Switch account"}
            icon={<AccountSwitcherIcon className={iconForeground} />}
            plated={nameplate != null}
            onClick={openAccountSwitcherModal}
        />
    );
}

function handleKeyDown(event: KeyboardEvent) {
    if (shouldIgnoreKeybindTarget(event.target)) return;

    const account = cloneAccounts().find(saved => matchesKeybind(event, saved.keybind));
    if (!account) return;

    event.preventDefault();
    event.stopPropagation();
    void login(account);
}

export default definePlugin({
    name: "AccountSwitcher",
    description: "Save accounts and switch between them from the user area or a hotkey.",
    tags: ["Utility", "Shortcuts"],
    authors: [{ name: "Donut Mods", id: 0n }],
    source: "https://github.com/donutmods-store/AccountSwitcher",
    dependencies: ["UserAreaAPI"],
    settings,

    userAreaButton: {
        icon: AccountSwitcherIcon,
        render: AccountSwitcherButton
    },

    start() {
        syncNativeAccounts();
        document.addEventListener("keydown", handleKeyDown, true);
    },

    stop() {
        document.removeEventListener("keydown", handleKeyDown, true);
        cachedPassword = null;
    }
});
