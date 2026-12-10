import { NextApiResponse } from "next"
import { envOrFail } from "@/utils/env"
import { SecretManagerServiceClient } from "@google-cloud/secret-manager"
import { withAuth } from "@/utils/middleware"
import { AuthedNextApiHandler } from "@/utils/types"
import { z } from "zod"

const secretmanagerClient = new SecretManagerServiceClient()

const gcpProjectId = envOrFail(
  "NEXT_PUBLIC_GCP_PROJECT_ID",
  process.env.NEXT_PUBLIC_GCP_PROJECT_ID,
)

const secretManagerLocation = envOrFail(
  "SECRET_MANAGER_LOCATION",
  process.env.SECRET_MANAGER_LOCATION,
  "us-central1",
)

const secretManagerRequest = z.object({
  key: z
    .string()
    .regex(
      /^[a-zA-Z0-9_-]{1,255}$/,
      "Secret ID must match [a-zA-Z0-9_-]{1,255}",
    ),
  value: z.string(),
})

export const getSecretKeyValue = async (secretId: string) => {
  try {
    const parent = `projects/${gcpProjectId}`
    const request = {
      name: `${parent}/secrets/${secretId}/versions/latest`,
    }
    const [response] = await secretmanagerClient.accessSecretVersion(request)
    const value = response.payload?.data?.toString()
    return value
  } catch (error) {
    console.error(error)
    return null
  }
}

const createSecret = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
) => {
  if (!req.user.isAdmin) {
    return res.status(403).json({ message: "Forbidden" })
  }

  const parsed = secretManagerRequest.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid secret payload" })
  }
  const { key: secretId, value } = parsed.data

  const parent = `projects/${gcpProjectId}`
  const secretKeyName = `${parent}/secrets/${secretId}`

  const request = {
    parent,
    secretId,
    secret: {
      replication: {
        userManaged: {
          replicas: [
            {
              location: secretManagerLocation,
            },
          ],
        },
      },
    },
  }

  let runFinally: boolean = true
  try {
    await secretmanagerClient.createSecret(request)
  } catch (error: any) {
    // exit finally if exception occures other than secret already exists
    if (error.code !== 6) {
      runFinally = false
      throw new Error("Create secret failed")
    }
  } finally {
    if (runFinally) {
      const buff = Buffer.from(value)
      const base64Data = buff.toString("base64")

      const versionRequest = {
        parent: secretKeyName,
        payload: {
          data: base64Data,
        },
      }

      await secretmanagerClient.addSecretVersion(versionRequest)
    }
  }

  return res.status(200).end()
}

const handler = async (req: AuthedNextApiHandler, res: NextApiResponse) => {
  try {
    if (req.method === "POST") return await createSecret(req, res)
    return res.status(405).json({ message: "Method Not Allowed" })
  } catch (error) {
    console.error(error)
    return res.status(500).end()
  }
}

export default withAuth(handler)
