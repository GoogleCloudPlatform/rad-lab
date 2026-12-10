import {
  getGitHubVariables,
  getSecretKeyValue,
  isValidModuleName,
} from "@/utils/api"
import { envOrFail } from "@/utils/env"
import { withAuth } from "@/utils/middleware"
import { AuthedNextApiHandler } from "@/utils/types"
import { NextApiResponse } from "next"

const GIT_TOKEN_SECRET_KEY_NAME = envOrFail(
  "GIT_TOKEN_SECRET_KEY_NAME",
  process.env.GIT_TOKEN_SECRET_KEY_NAME,
)

const getVariablesFromGitHub = async (
  _req: AuthedNextApiHandler,
  res: NextApiResponse,
  moduleName: string,
) => {
  const secret = await getSecretKeyValue(GIT_TOKEN_SECRET_KEY_NAME)
  const variables = await getGitHubVariables(moduleName, secret)
  return res.status(200).json({ variables })
}

const handler = async (req: AuthedNextApiHandler, res: NextApiResponse) => {
  try {
    const { moduleName } = req.query
    if (typeof moduleName !== "string" || !isValidModuleName(moduleName)) {
      return res.status(400).json({ message: "Invalid module name" })
    }
    if (req.method === "GET")
      return getVariablesFromGitHub(req, res, moduleName)
    return res.status(405).json({ message: "Method Not Allowed" })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ message: "Internal Server Error" })
  }
}

export default withAuth(handler)
