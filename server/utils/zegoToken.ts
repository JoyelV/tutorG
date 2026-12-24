import { createCipheriv, randomBytes, randomInt } from 'crypto';

/**
 * Makes a ZegoCloud "Token04", which lets one person use one app until it expires.
 *
 * The layout is the one Zego's own web SDK builds in `generateKitTokenForTest`:
 * "04" + base64(expiry: 8 bytes, IV length: 2, IV, ciphertext length: 2, ciphertext), where the
 * ciphertext is the JSON below, encrypted with AES-256-CBC and the server secret as the key.
 */
export function generateZegoToken(
    appId: number,
    userId: string,
    serverSecret: string,
    lastsSeconds: number,
    payload: string,
): string {
    const now = Math.floor(Date.now() / 1000);
    const expire = now + lastsSeconds;
    const plainText = JSON.stringify({
        app_id: appId, user_id: userId, nonce: randomInt(2 ** 31 - 1), ctime: now, expire, payload,
    });

    const iv = randomBytes(8).toString('hex'); // 16 printable bytes, like the SDK
    const cipher = createCipheriv('aes-256-cbc', Buffer.from(serverSecret, 'utf8'), iv);
    const cipherText = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);

    const expiry = Buffer.alloc(8);
    expiry.writeBigInt64BE(BigInt(expire));
    const length = (part: { length: number }) => {
        const bytes = Buffer.alloc(2);
        bytes.writeUInt16BE(part.length);
        return bytes;
    };
    return '04' + Buffer.concat([expiry, length(iv), Buffer.from(iv), length(cipherText), cipherText]).toString('base64');
}
